import { describe, expect, it } from "vitest";
import { buildDaySlots, isLiveNow, passingLabel } from "./schedule";
import type { Course } from "./types";

function course(id: string, startTime: string, endTime: string): Course {
  return {
    id,
    subject: `Cours ${id}`,
    teacher: "",
    room: "",
    startTime,
    endTime,
    recurrence: { type: "weekly", weekday: 0 },
  };
}

describe("buildDaySlots", () => {
  it("never shows a gap before the first class of the day", () => {
    // First class starts well after SCHOOL_DAY_START (08:00) — there must
    // be no leading "Intercours"/"Pause"/free slot before it.
    const slots = buildDaySlots([course("a", "08:05", "08:55"), course("b", "10:10", "17:00")]);
    expect(slots[0]).toMatchObject({ kind: "course", course: { id: "a" } });
  });

  it("labels a 5-minute passing period as 'passing', not a heure de trou", () => {
    const slots = buildDaySlots([course("a", "08:05", "08:55"), course("b", "09:00", "17:00")]);
    const free = slots.filter((s) => s.kind === "free");
    const passing = slots.filter((s) => s.kind === "passing");
    expect(free).toHaveLength(0);
    expect(passing).toHaveLength(1);
    expect(passing[0]).toMatchObject({ startTime: "08:55", endTime: "09:00" });
  });

  it("treats a 15-minute récréation as 'passing', not free time", () => {
    // Isolates a single 15-minute gap (09:55-10:10).
    const slots = buildDaySlots([course("a", "08:00", "09:55"), course("b", "10:10", "17:00")]);
    const free = slots.filter((s) => s.kind === "free");
    const passing = slots.filter((s) => s.kind === "passing");
    expect(free).toHaveLength(0);
    expect(passing).toHaveLength(1);
    expect(passing[0]).toMatchObject({ startTime: "09:55", endTime: "10:10" });
  });

  it("still reports a real gap of 30 minutes or more as 'free'", () => {
    // Isolates a single 55-minute gap (09:55-10:50).
    const slots = buildDaySlots([course("a", "08:00", "09:55"), course("b", "10:50", "17:00")]);
    const free = slots.filter((s) => s.kind === "free");
    expect(free).toHaveLength(1);
    expect(free[0]).toMatchObject({ startTime: "09:55", endTime: "10:50" });
  });

  it("never shows a gap after the last class of the day", () => {
    // Last class ends well before SCHOOL_DAY_END (17:00) — there must be
    // no trailing "heure de trou" after it.
    const slots = buildDaySlots([course("a", "08:05", "08:55"), course("b", "10:10", "10:55")]);
    expect(slots.at(-1)).toMatchObject({ kind: "course", course: { id: "b" } });
  });

  it("labels a real midday gap as the pause déjeuner, not an heure de trou", () => {
    const slots = buildDaySlots([
      course("a", "08:00", "11:55"),
      course("b", "13:30", "15:00"),
      course("c", "16:00", "17:00"),
    ]);
    expect(slots.filter((s) => s.kind === "lunch")).toEqual([
      { kind: "lunch", startTime: "11:55", endTime: "13:30" },
    ]);
    // The afternoon gap is still a normal heure de trou.
    expect(slots.filter((s) => s.kind === "free")).toEqual([
      { kind: "free", startTime: "15:00", endTime: "16:00" },
    ]);
  });

  it("recognises a second-service lunch (12:55-14:00)", () => {
    const slots = buildDaySlots([course("a", "08:00", "12:55"), course("b", "14:00", "17:00")]);
    expect(slots[1]).toMatchObject({ kind: "lunch", startTime: "12:55", endTime: "14:00" });
  });

  it("doesn't call a short midday gap a lunch break", () => {
    const slots = buildDaySlots([course("a", "08:00", "11:55"), course("b", "12:00", "17:00")]);
    expect(slots.some((s) => s.kind === "lunch")).toBe(false);
  });

  it("doesn't call a gap starting before 11:30 a lunch break, even if it overlaps lunchtime", () => {
    // 10:30-12:25 overlaps the lunch window but starts well before it — it's
    // a normal heure de trou that happens to run late, not "the" lunch break.
    const slots = buildDaySlots([course("a", "08:00", "10:30"), course("b", "12:25", "17:00")]);
    expect(slots.filter((s) => s.kind === "lunch")).toEqual([]);
    expect(slots.filter((s) => s.kind === "free")).toEqual([
      { kind: "free", startTime: "10:30", endTime: "12:25" },
    ]);
  });

  it("treats a gap starting exactly at 11:30 as lunch", () => {
    const slots = buildDaySlots([course("a", "08:00", "11:30"), course("b", "12:30", "17:00")]);
    expect(slots.filter((s) => s.kind === "lunch")).toEqual([
      { kind: "lunch", startTime: "11:30", endTime: "12:30" },
    ]);
  });

  it("shows the whole school day as free when there are no classes at all", () => {
    const slots = buildDaySlots([]);
    expect(slots).toEqual([{ kind: "free", startTime: "08:00", endTime: "17:00" }]);
  });

  it("never leaves a gap unaccounted for — every minute of the day is covered", () => {
    const slots = buildDaySlots([course("a", "08:05", "08:55"), course("b", "11:00", "11:50")]);
    for (let i = 0; i < slots.length - 1; i++) {
      const current = slots[i];
      const currentEnd = current.kind === "course" ? current.course.endTime : current.endTime;
      const next = slots[i + 1];
      const nextStart = next.kind === "course" ? next.course.startTime : next.startTime;
      expect(currentEnd).toBe(nextStart);
    }
  });
});

describe("passingLabel", () => {
  it("reads 'Intercours' for a short room-change gap", () => {
    expect(passingLabel("08:55", "09:00")).toBe("Intercours");
    expect(passingLabel("08:55", "09:05")).toBe("Intercours"); // exactly 10 min
  });

  it("reads 'Pause' for a récréation-sized gap", () => {
    expect(passingLabel("09:55", "10:10")).toBe("Pause"); // 15 min
    expect(passingLabel("09:55", "10:25")).toBe("Pause"); // 29 min, still under the free threshold
  });
});

describe("isLiveNow", () => {
  it("is true while a normal course is running", () => {
    expect(isLiveNow(course("a", "09:00", "10:00"), new Date(2026, 10, 23, 9, 30))).toBe(true);
  });

  it("is always false for a cancelled course, even during its time slot", () => {
    const cancelled: Course = { ...course("a", "09:00", "10:00"), status: "annule" };
    expect(isLiveNow(cancelled, new Date(2026, 10, 23, 9, 30))).toBe(false);
  });
});

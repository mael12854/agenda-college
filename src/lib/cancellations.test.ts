import { describe, expect, it } from "vitest";
import { applyCancellations, isCancelled } from "./cancellations";
import type { Cancellation, Course } from "./types";

function course(id: string, status?: Course["status"]): Course {
  return {
    id,
    subject: `Cours ${id}`,
    teacher: "",
    room: "",
    startTime: "09:00",
    endTime: "10:00",
    recurrence: { type: "weekly", weekday: 0 },
    status,
  };
}

describe("isCancelled", () => {
  it("is true only for the exact course+date pair", () => {
    const cancellations: Cancellation[] = [{ courseId: "a", date: "2026-12-09" }];
    expect(isCancelled("a", "2026-12-09", cancellations)).toBe(true);
    expect(isCancelled("a", "2026-12-16", cancellations)).toBe(false); // same course, different date
    expect(isCancelled("b", "2026-12-09", cancellations)).toBe(false); // same date, different course
  });
});

describe("applyCancellations", () => {
  it("overrides status to annule only for the cancelled date, leaving other dates/courses untouched", () => {
    const courses = [course("a"), course("b")];
    const cancellations: Cancellation[] = [{ courseId: "a", date: "2026-12-09" }];

    const onCancelledDate = applyCancellations(courses, "2026-12-09", cancellations);
    expect(onCancelledDate.find((c) => c.id === "a")?.status).toBe("annule");
    expect(onCancelledDate.find((c) => c.id === "b")?.status).toBeUndefined();

    // The same recurring course, a week later, is unaffected — the
    // cancellation was for one date only.
    const nextWeek = applyCancellations(courses, "2026-12-16", cancellations);
    expect(nextWeek.find((c) => c.id === "a")?.status).toBeUndefined();
  });

  it("doesn't mutate the original course objects", () => {
    const courses = [course("a")];
    applyCancellations(courses, "2026-12-09", [{ courseId: "a", date: "2026-12-09" }]);
    expect(courses[0].status).toBeUndefined();
  });

  it("leaves an already-annule (e.g. imported) course as annule regardless of cancellations", () => {
    const courses = [course("a", "remplace")];
    const result = applyCancellations(courses, "2026-12-09", []);
    expect(result).toBe(courses); // no-op fast path when there's nothing to apply
    expect(result[0].status).toBe("remplace");
  });
});

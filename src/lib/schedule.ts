import type { Course } from "./types";
import { timeToMinutes } from "./date";

export const SCHOOL_DAY_START = "08:00";
export const SCHOOL_DAY_END = "17:00";

/**
 * A gap shorter than this isn't a real "heure de trou" — it's either the
 * few minutes it takes to change rooms ("intercours") or a récréation-sized
 * break ("pause"), not genuine free time to reclaim. Still shown (never
 * silently skip time in the schedule), just not styled as "Tu es libre".
 * A 15-minute gap is a récréation, not free time, so the threshold sits
 * above it.
 */
export const MIN_FREE_SLOT_MINUTES = 30;

/** At or below this, a non-free gap reads as "Intercours"; above it, "Pause". */
export const PASSING_LABEL_MAX_MINUTES = 10;

/**
 * A real gap (≥ MIN_FREE_SLOT_MINUTES) that STARTS within this window is
 * the "pause déjeuner", not an "heure de trou" — whether you eat at the
 * first service (11:55-13:30) or the second (12:55-14:00). A gap that
 * merely overlaps midday but starts earlier (e.g. 10:30-12:25) is a normal
 * heure de trou that happens to run into lunchtime, not the lunch break
 * itself — hence checking the gap's start, not whether it overlaps at all.
 */
export const LUNCH_WINDOW_START = "11:30";
export const LUNCH_WINDOW_END = "14:00";

export interface FreeSlot {
  kind: "free";
  startTime: string;
  endTime: string;
}
export interface PassingSlot {
  kind: "passing";
  startTime: string;
  endTime: string;
}
export interface LunchSlot {
  kind: "lunch";
  startTime: string;
  endTime: string;
}
export interface CourseSlot {
  kind: "course";
  course: Course;
}
export type DaySlot = FreeSlot | PassingSlot | LunchSlot | CourseSlot;

/**
 * Merges the day's courses with the gaps between them ("heures de trou",
 * "pause déjeuner" and "intercours").
 */
export function buildDaySlots(coursesToday: Course[]): DaySlot[] {
  const slots: DaySlot[] = [];

  // A day with no classes at all has no first/last course to anchor on, so
  // it falls back to the generic SCHOOL_DAY_START-SCHOOL_DAY_END window,
  // shown as one free block.
  if (coursesToday.length === 0) {
    slots.push({ kind: "free", startTime: SCHOOL_DAY_START, endTime: SCHOOL_DAY_END });
    return slots;
  }

  const lunchStart = timeToMinutes(LUNCH_WINDOW_START);
  const lunchEnd = timeToMinutes(LUNCH_WINDOW_END);
  let hadLunch = false;

  const pushGap = (start: number, end: number) => {
    if (end <= start) return;
    let kind: "free" | "passing" | "lunch" =
      end - start >= MIN_FREE_SLOT_MINUTES ? "free" : "passing";
    // Only one lunch break a day: the first real gap that starts in the
    // lunch window (not merely one that overlaps it).
    if (kind === "free" && !hadLunch && start >= lunchStart && start < lunchEnd) {
      kind = "lunch";
      hadLunch = true;
    }
    slots.push({ kind, startTime: minutesToTime(start), endTime: minutesToTime(end) });
  };

  // Otherwise the timeline runs from the first class to the last — never a
  // fixed wall-clock time. There's no "heure de trou" before your day has
  // started or after it's done; the first and last class define the day's
  // own start and end.
  let cursor = timeToMinutes(coursesToday[0].startTime);

  for (const course of coursesToday) {
    const start = timeToMinutes(course.startTime);
    const end = timeToMinutes(course.endTime);
    if (start > cursor) {
      pushGap(cursor, start);
    }
    slots.push({ kind: "course", course });
    cursor = Math.max(cursor, end);
  }

  return slots;
}

export function passingLabel(startTime: string, endTime: string): string {
  const minutes = timeToMinutes(endTime) - timeToMinutes(startTime);
  return minutes <= PASSING_LABEL_MAX_MINUTES ? "Intercours" : "Pause";
}

function minutesToTime(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function isLiveNow(course: Course, now: Date): boolean {
  if (course.status === "annule") return false; // a cancelled class is never "EN COURS"
  const nowMin = now.getHours() * 60 + now.getMinutes();
  return nowMin >= timeToMinutes(course.startTime) && nowMin < timeToMinutes(course.endTime);
}

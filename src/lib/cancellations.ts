import type { Cancellation, Course } from "./types";

export function isCancelled(
  courseId: string,
  date: string,
  cancellations: Cancellation[],
): boolean {
  return cancellations.some((c) => c.courseId === courseId && c.date === date);
}

/**
 * Overrides each course's status to "annule" for `date` when a manual,
 * per-occurrence cancellation exists for it — without touching the
 * underlying Course (a recurring course is shared by every occurrence, so
 * this is a read-time overlay, never a mutation). A course with no
 * matching cancellation is returned as-is, imported "annule" status
 * included.
 */
export function applyCancellations(
  courses: Course[],
  date: string,
  cancellations: Cancellation[],
): Course[] {
  if (cancellations.length === 0) return courses;
  return courses.map((c) =>
    isCancelled(c.id, date, cancellations) ? { ...c, status: "annule" } : c,
  );
}

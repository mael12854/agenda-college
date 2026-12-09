import type { AppData, Cancellation, Course, Homework, Settings } from "./types";

// Keys match the "stockage local" note in the brand guidelines (screen 08):
// creno.prenom, creno.cours[], creno.recurrences[]. Recurrence lives
// embedded on each course rather than in a separate array — it's a
// property of the course, not an independent entity — but the namespacing
// and the "no server" contract are unchanged from the spec. The rentrée
// date isn't stored here: it's a fixed constant (TERM_START in
// lib/recurrence.ts), not a per-student setting.
const KEY_PRENOM = "creno.prenom";
const KEY_COURS = "creno.cours";
const KEY_DEVOIRS = "creno.devoirs";
/** The student's own EcoleDirecte iCal link, saved so "Resynchroniser" is one tap. Never sent anywhere but api/ics-proxy. */
const KEY_ICAL_URL = "creno.icalUrl";
/** Per-occurrence manual cancellations — "this course, this date only". See Cancellation in lib/types.ts. */
const KEY_ANNULATIONS = "creno.annulations";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function write<T>(key: string, value: T): void {
  localStorage.setItem(key, JSON.stringify(value));
}

export function loadData(): AppData {
  const settings: Settings = {
    firstName: read<string | null>(KEY_PRENOM, null),
    icalUrl: read<string | null>(KEY_ICAL_URL, null),
  };
  const courses = read<Course[]>(KEY_COURS, []);
  const homework = read<Homework[]>(KEY_DEVOIRS, []);
  const cancellations = read<Cancellation[]>(KEY_ANNULATIONS, []);
  return { settings, courses, homework, cancellations };
}

export function saveFirstName(name: string | null): void {
  if (name === null) localStorage.removeItem(KEY_PRENOM);
  else write(KEY_PRENOM, name);
}

export function saveIcalUrl(url: string | null): void {
  if (url === null) localStorage.removeItem(KEY_ICAL_URL);
  else write(KEY_ICAL_URL, url);
}

export function saveCourses(courses: Course[]): void {
  write(KEY_COURS, courses);
}

export function saveHomework(homework: Homework[]): void {
  write(KEY_DEVOIRS, homework);
}

export function saveCancellations(cancellations: Cancellation[]): void {
  write(KEY_ANNULATIONS, cancellations);
}

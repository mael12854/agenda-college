import { useMemo, useState } from "react";
import { useStore } from "../lib/store";
import { addDays, formatDayHeading, isSameDate, toISODate } from "../lib/date";
import { coursesOn, TERM_START } from "../lib/recurrence";
import { buildDaySlots, isLiveNow } from "../lib/schedule";
import { findNextCourse } from "../lib/nextCourse";
import { applyCancellations } from "../lib/cancellations";
import { useNow } from "../lib/useNow";
import type { Course } from "../lib/types";
import { DaySlotRow } from "../components/DaySlotRow";
import { NextCourseCard } from "../components/NextCourseCard";
import { CourseInfoModal } from "../components/CourseInfoModal";
import { ImportScheduleButton } from "../components/ImportScheduleButton";
import "./Today.css";

export function Today() {
  const { settings, courses, homework, cancellations, cancelOccurrence, uncancelOccurrence } =
    useStore();
  const [offset, setOffset] = useState(0);
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
  const now = useNow();
  const date = useMemo(() => addDays(now, offset), [now, offset]);
  const dateISO = useMemo(() => toISODate(date), [date]);
  const today = isSameDate(date, now);

  const todaysCourses = useMemo(
    () => applyCancellations(coursesOn(courses, date, TERM_START), dateISO, cancellations),
    [courses, date, dateISO, cancellations],
  );
  const slots = useMemo(() => buildDaySlots(todaysCourses), [todaysCourses]);

  const pendingHomework = useMemo(
    () => homework.filter((h) => !h.done),
    [homework],
  );

  const nextCourse = useMemo(
    () => findNextCourse(courses, now, TERM_START, cancellations),
    [courses, now, cancellations],
  );

  if (courses.length === 0) {
    return (
      <div className="screen">
        <span className="eyebrow">
          {settings.firstName ? `Salut ${settings.firstName}` : "Ta journée"}
        </span>
        <h1 className="title-xl">Ta journée</h1>
        <div className="card today__empty">
          Aucun emploi du temps — importe un JSON pour commencer.
        </div>
        <ImportScheduleButton />
      </div>
    );
  }

  return (
    <div className="screen">
      <div className="today__header">
        <span className="eyebrow">
          {settings.firstName ? `Salut ${settings.firstName}` : "Ta journée"}
        </span>
        <div className="today__nav">
          <button
            type="button"
            className="today__nav-btn"
            onClick={() => setOffset((o) => o - 1)}
            aria-label="Jour précédent"
          >
            ‹
          </button>
          <button
            type="button"
            className="today__nav-btn"
            onClick={() => setOffset((o) => o + 1)}
            aria-label="Jour suivant"
          >
            ›
          </button>
        </div>
      </div>
      <h1 className="title-xl">{formatDayHeading(date)}</h1>

      {today && <NextCourseCard next={nextCourse} now={now} />}

      <p className="today__summary">
        {todaysCourses.length === 0
          ? "Aucun cours ce jour."
          : `${todaysCourses.length} cours${
              slots.some((s) => s.kind === "free") ? ", des heures de trou" : ""
            }.`}
      </p>

      {slots.length === 0 ? (
        <div className="card today__empty">Rien de prévu aujourd'hui.</div>
      ) : (
        <div className="today__slots">
          {slots.map((slot, i) => (
            <DaySlotRow
              key={i}
              slot={slot}
              live={
                today &&
                slot.kind === "course" &&
                isLiveNow(slot.course, now)
              }
              onSelectCourse={setSelectedCourse}
            />
          ))}
        </div>
      )}

      {pendingHomework.length > 0 && (
        <div className="today__homework">
          <span className="today__homework-count">{pendingHomework.length}</span>
          <span>
            devoir{pendingHomework.length > 1 ? "s" : ""} à rendre
          </span>
        </div>
      )}

      {selectedCourse && (
        <CourseInfoModal
          course={selectedCourse}
          onClose={() => setSelectedCourse(null)}
          onToggleCancel={() => {
            if (selectedCourse.status === "annule") {
              uncancelOccurrence(selectedCourse.id, dateISO);
            } else {
              cancelOccurrence(selectedCourse.id, dateISO);
            }
            setSelectedCourse(null);
          }}
        />
      )}
    </div>
  );
}

import type { Override, Person, Status } from "./status.ts";
import { addDays, weekdayOf } from "./time.ts";

export interface Resolved {
  status: Status;
  override?: Override;
}

// newest covering override wins, otherwise the weekly schedule
export function resolve(p: Person, date: string): Resolved {
  for (let i = p.overrides.length - 1; i >= 0; i--) {
    const o = p.overrides[i];
    if (o.start <= date && date <= o.end) return { status: o.status, override: o };
  }
  return { status: p.weekly[weekdayOf(date)] ?? "off" };
}

// remove date from every override, splitting ranges that straddle it
// the right half gets a fresh id, a derived one collides when the same range is split twice
export function clearDay(overrides: Override[], date: string, newId: () => string = () => crypto.randomUUID().slice(0, 8)): Override[] {
  const out: Override[] = [];
  for (const o of overrides) {
    if (date < o.start || date > o.end) {
      out.push(o);
      continue;
    }
    if (o.start < date) out.push({ ...o, end: addDays(date, -1) });
    if (date < o.end) out.push({ ...o, id: newId(), start: addDays(date, 1) });
  }
  return out;
}

// set one day. "default" or a status matching the schedule just clears the day
export function setDay(p: Person, date: string, status: Status | "default", id: string, now = Date.now()): Person {
  const overrides = clearDay(p.overrides, date);
  if (status !== "default" && status !== p.weekly[weekdayOf(date)]) {
    overrides.push({ id, status, start: date, end: date, createdAt: now });
  }
  return { ...p, overrides };
}

// keep a month of history for the board, drop the rest so the blob stays small
export function prune(overrides: Override[], today: string, keepDays = 31): Override[] {
  const cutoff = addDays(today, -keepDays);
  return overrides.filter((o) => o.end >= cutoff);
}

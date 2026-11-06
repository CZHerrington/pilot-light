// dates are plain yyyy-mm-dd strings everywhere, compared lexically
// vercel runs in utc, so "today" is always computed in the office tz explicitly

export const OFFICE_TZ = process.env.OFFICE_TZ || "America/New_York";

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isISODate(v: unknown): v is string {
  if (typeof v !== "string" || !ISO_RE.test(v)) return false;
  const d = new Date(v + "T12:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function todayISO(now: Date = new Date(), tz: string = OFFICE_TZ): string {
  // en-CA formats as yyyy-mm-dd
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

// noon utc so dst never pushes us across a date line
const at = (iso: string) => new Date(iso + "T12:00:00Z");

export function weekdayOf(iso: string): number {
  return at(iso).getUTCDay();
}

export function addDays(iso: string, n: number): string {
  const d = at(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// monday of the week containing iso
export function mondayOf(iso: string): string {
  const wd = weekdayOf(iso);
  return addDays(iso, wd === 0 ? -6 : 1 - wd);
}

export function shortLabel(iso: string): string {
  return at(iso).toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric", timeZone: "UTC" });
}

export function ago(ms: number | undefined, now: number = Date.now()): string {
  if (!ms) return "never";
  const m = Math.round((now - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}

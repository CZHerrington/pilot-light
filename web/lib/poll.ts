import { OFFICE_TZ } from "./time.ts";

// how often lights check in. the server decides and tells each light via the x-poll header,
// so the pace can change here without reflashing anything

export const DAY_POLL_S = 60;
export const NIGHT_POLL_S = 30 * 60;
export const NIGHT_FROM_H = 19; // 7pm office time
export const NIGHT_UNTIL_H = 6; // 6am office time

// firmware before office-light/2 ignores x-poll and checks every 10 min
export const LEGACY_POLL_S = 10 * 60;

function secondsIntoDay(now: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return n("hour") * 3600 + n("minute") * 60 + n("second");
}

// every minute by day, every 30 min overnight, but never sleeping past the morning switch
export function pollSeconds(now: Date = new Date(), tz: string = OFFICE_TZ): number {
  const t = secondsIntoDay(now, tz);
  const from = NIGHT_FROM_H * 3600;
  const until = NIGHT_UNTIL_H * 3600;
  if (t >= until && t < from) return DAY_POLL_S;
  const toMorning = (until - t + 86400) % 86400;
  return Math.max(DAY_POLL_S, Math.min(NIGHT_POLL_S, toMorning));
}

// office-light/N in the user agent, N >= 2 reads x-poll
export function honorsPoll(userAgent: string | null): boolean {
  const m = /^office-light\/(\d+)/.exec(userAgent ?? "");
  return !!m && Number(m[1]) >= 2;
}

// ~3 missed checks, plus a minute of slack for retries and slow handshakes
export function staleAfterMs(pollS: number = LEGACY_POLL_S): number {
  return (3 * pollS + 60) * 1000;
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { clearDay, prune, resolve, setDay } from "./resolve.ts";
import { DEFAULT_WEEKLY, STATUSES, STATUS_META, type Override, type Person } from "./status.ts";
import { DAY_POLL_S, honorsPoll, LEGACY_POLL_S, NIGHT_POLL_S, pollSeconds, staleAfterMs } from "./poll.ts";
import { addDays, isISODate, mondayOf, todayISO, weekdayOf } from "./time.ts";
import { ipAllowed, parseAllowlist } from "./ip.ts";
import { lights } from "./lights.ts";
import { getStore, newPersonId, normalizeSeen } from "./store.ts";

const zach = (): Person => ({
  id: "z",
  name: "Zach",
  weekly: ["off", "office", "remote", "office", "remote", "office", "off"],
  overrides: [],
});

test("schedule fallback", () => {
  assert.equal(resolve(zach(), "2026-10-19").status, "office"); // mon
  assert.equal(resolve(zach(), "2026-10-20").status, "remote"); // tue
  assert.equal(resolve(zach(), "2026-10-18").status, "off"); // sun
});

test("newest override wins", () => {
  const p = zach();
  p.overrides.push({ id: "a", status: "conference", start: "2026-10-19", end: "2026-10-23", createdAt: 1 });
  p.overrides.push({ id: "b", status: "out", start: "2026-10-21", end: "2026-10-21", createdAt: 2 });
  assert.equal(resolve(p, "2026-10-20").status, "conference");
  assert.equal(resolve(p, "2026-10-21").status, "out");
  assert.equal(resolve(p, "2026-10-24").status, "off");
});

test("clearDay splits a range", () => {
  const o = [{ id: "a", status: "out" as const, start: "2026-10-19", end: "2026-10-23", createdAt: 1 }];
  const r = clearDay(o, "2026-10-21");
  assert.deepEqual(r.map((x) => [x.start, x.end]), [["2026-10-19", "2026-10-20"], ["2026-10-22", "2026-10-23"]]);
  assert.deepEqual(clearDay(o, "2026-10-19").map((x) => [x.start, x.end]), [["2026-10-20", "2026-10-23"]]);
  assert.deepEqual(clearDay([{ ...o[0], end: "2026-10-19" }], "2026-10-19"), []);
});

test("splitting the same range twice keeps ids unique", () => {
  let o: Override[] = [{ id: "a", status: "conference", start: "2026-10-19", end: "2026-10-23", createdAt: 1 }];
  o = clearDay(o, "2026-10-22");
  o = clearDay(o, "2026-10-20");
  assert.deepEqual(o.map((x) => [x.start, x.end]), [["2026-10-19", "2026-10-19"], ["2026-10-21", "2026-10-21"], ["2026-10-23", "2026-10-23"]]);
  assert.equal(new Set(o.map((x) => x.id)).size, 3);
});

test("setDay to the usual status leaves no override", () => {
  let p = setDay(zach(), "2026-10-19", "out", "x");
  assert.equal(resolve(p, "2026-10-19").status, "out");
  p = setDay(p, "2026-10-19", "office", "y"); // monday's usual
  assert.equal(p.overrides.length, 0);
  p = setDay(p, "2026-10-19", "remote", "z");
  p = setDay(p, "2026-10-19", "default", "w");
  assert.equal(p.overrides.length, 0);
});

test("prune keeps recent history", () => {
  const o = [
    { id: "old", status: "out" as const, start: "2026-08-01", end: "2026-08-02", createdAt: 1 },
    { id: "new", status: "out" as const, start: "2026-10-01", end: "2026-10-02", createdAt: 1 },
  ];
  assert.deepEqual(prune(o, "2026-10-16").map((x) => x.id), ["new"]);
});

test("dates", () => {
  assert.equal(weekdayOf("2026-10-16"), 5);
  assert.equal(mondayOf("2026-10-18"), "2026-10-12"); // sunday belongs to the prior week
  assert.equal(mondayOf("2026-10-12"), "2026-10-12");
  assert.equal(addDays("2026-11-01", 1), "2026-11-02"); // dst end
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.ok(isISODate("2026-02-28"));
  assert.ok(!isISODate("2026-02-30"));
  assert.ok(!isISODate("10/16/2026"));
  // 9pm et on oct 16 is already oct 17 in utc
  assert.equal(todayISO(new Date("2026-10-17T01:00:00Z"), "America/New_York"), "2026-10-16");
  assert.equal(todayISO(new Date("2026-10-17T05:00:00Z"), "America/New_York"), "2026-10-17");
  assert.equal(DEFAULT_WEEKLY.length, 7);
});

test("ip allowlist", () => {
  const l = parseAllowlist(" 203.0.113.0/24, 198.51.100.7 ,2001:db8::1");
  assert.ok(ipAllowed("203.0.113.200", l));
  assert.ok(ipAllowed("198.51.100.7", l));
  assert.ok(ipAllowed("::ffff:198.51.100.7", l));
  assert.ok(ipAllowed("2001:DB8::1", l));
  assert.ok(!ipAllowed("203.0.114.1", l));
  assert.ok(!ipAllowed("198.51.100.8", l));
  assert.ok(ipAllowed("250.1.2.3", ["240.0.0.0/4"])); // high bit set, signed-int trap
  assert.ok(ipAllowed("8.8.8.8", ["0.0.0.0/0"]));
});

test("light sync state", () => {
  const now = Date.parse("2026-10-19T14:00:00Z");
  const devices = { t1: "z", t2: "z", t3: "z", t4: "z", t5: "gone" };
  const seen = {
    t1: { at: now - 60_000, led: "0000FF" }, // monday = office, caught up
    t2: { at: now - 60_000, led: "00FF00" }, // still showing remote
    t3: { at: now - staleAfterMs() - 1, led: "00FF00" }, // stale, so not "pending"
    t4: { at: now - 60_000 }, // entry from before the led was recorded
  };
  const by = Object.fromEntries(lights(devices, seen, [zach()], "2026-10-19", now).map((l) => [l.token, l]));
  assert.deepEqual([by.t1.fresh, by.t1.pending, by.t1.expected, by.t1.showing], [true, false, "office", "office"]);
  assert.deepEqual([by.t2.pending, by.t2.showing], [true, "remote"]);
  assert.deepEqual([by.t3.fresh, by.t3.pending], [false, false]);
  assert.deepEqual([by.t4.fresh, by.t4.pending, by.t4.showing], [true, false, undefined]);
  assert.deepEqual([by.t5.name, by.t5.fresh, by.t5.expected], ["unknown", false, "off"]);
});

// the firmware only accepts exactly six hex digits, and must be able to tell statuses apart
test("device contract: every led is RRGGBB and unique", () => {
  for (const s of STATUSES) assert.match(STATUS_META[s].led, /^[0-9A-F]{6}$/);
  assert.equal(new Set(STATUSES.map((s) => STATUS_META[s].led)).size, STATUSES.length);
});

// prod redis still holds bare-ms entries from before the led was recorded
test("seen entries: old and new formats", () => {
  assert.deepEqual(normalizeSeen({ a: 123, b: { at: 456, led: "FF0000" } }), { a: { at: 123 }, b: { at: 456, led: "FF0000" } });
});

// instants by new york wall clock in winter (est, -05:00)
const et = (hhmmss: string, day = "2026-12-14") => new Date(`${day}T${hhmmss}-05:00`);

test("poll pace: every minute by day, 30 min overnight, never past 6am", () => {
  assert.equal(pollSeconds(et("12:00:00")), DAY_POLL_S);
  assert.equal(pollSeconds(et("06:00:00")), DAY_POLL_S);
  assert.equal(pollSeconds(et("18:59:59")), DAY_POLL_S);
  assert.equal(pollSeconds(et("19:00:00")), NIGHT_POLL_S);
  assert.equal(pollSeconds(et("23:30:00")), NIGHT_POLL_S);
  assert.equal(pollSeconds(et("02:00:00")), NIGHT_POLL_S);
  assert.equal(pollSeconds(et("05:50:00")), 600); // wakes right at 6
  assert.equal(pollSeconds(et("05:59:30")), DAY_POLL_S); // floor, never shorter than a day check
  // summer time too: 12:00 edt is 16:00Z
  assert.equal(pollSeconds(new Date("2026-07-01T16:00:00Z")), DAY_POLL_S);
  assert.equal(pollSeconds(new Date("2026-07-01T23:30:00Z")), NIGHT_POLL_S); // 7:30pm edt
});

test("firmware version from user agent", () => {
  assert.ok(honorsPoll("office-light/2"));
  assert.ok(honorsPoll("office-light/10"));
  assert.ok(!honorsPoll("office-light/1"));
  assert.ok(!honorsPoll("curl/8.0"));
  assert.ok(!honorsPoll(null));
});

test("staleness follows the interval the light was given", () => {
  const now = Date.parse("2026-12-14T17:00:00Z");
  const devices = { day: "z", night: "z", old: "z" };
  const seen = {
    day: { at: now - 5 * 60_000, led: "0000FF", poll: DAY_POLL_S }, // 5 min quiet on a 1 min pace = stale
    night: { at: now - 45 * 60_000, led: "0000FF", poll: NIGHT_POLL_S }, // 45 min on a 30 min pace = fine
    old: { at: now - 20 * 60_000, led: "0000FF" }, // pre-poll entry, judged on the old 10 min pace
  };
  const by = Object.fromEntries(lights(devices, seen, [zach()], "2026-12-14", now).map((l) => [l.token, l]));
  assert.deepEqual([by.day.fresh, by.night.fresh, by.old.fresh], [false, true, true]);
  assert.equal(by.old.poll, LEGACY_POLL_S);
});

test("person ids survive the redis client", async (t) => {
  // fake upstash: just enough of hset/hget/hgetall behind the real client
  const db: Record<string, Record<string, string>> = {};
  const run = ([cmd, key, ...args]: string[]) => {
    const h = (db[key] ??= {});
    if (cmd === "hset") h[args[0]] = args[1];
    return cmd === "hget" ? (h[args[0]] ?? null) : cmd === "hgetall" ? Object.entries(h).flat() : 1;
  };
  const enc = (v: unknown): unknown => (Array.isArray(v) ? v.map(enc) : typeof v === "string" ? btoa(v) : v);
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); // one command, or a list of them when the client batches
    return Response.json(Array.isArray(body[0]) ? body.map((c: string[]) => ({ result: enc(run(c)) })) : { result: enc(run(body)) });
  });
  process.env.KV_REST_API_URL = "http://redis.test";
  process.env.KV_REST_API_TOKEN = "x";
  const store = getStore();

  const digits = "12345678-0000-4000-8000-000000000000";
  const id = newPersonId(digits);
  assert.equal(id, "p12345678");
  await store.putDevice("light", id);
  assert.equal(await store.devicePerson("light"), id);
  assert.equal((await store.listDevices()).light, id);

  // the bug this guards against: without the letter it comes back as a number
  await store.putDevice("bare", digits.slice(0, 8));
  assert.equal(typeof (await store.devicePerson("bare")), "number");
});

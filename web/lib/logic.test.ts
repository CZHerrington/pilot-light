import { test } from "node:test";
import assert from "node:assert/strict";
import { clearDay, prune, resolve, setDay } from "./resolve.ts";
import { DEFAULT_WEEKLY, type Person } from "./status.ts";
import { addDays, isISODate, mondayOf, todayISO, weekdayOf } from "./time.ts";
import { ipAllowed, parseAllowlist } from "./ip.ts";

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

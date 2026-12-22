"use server";

import { randomBytes, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getStore, newPersonId } from "@/lib/store.ts";
import { prune, setDay } from "@/lib/resolve.ts";
import { DEFAULT_WEEKLY, isStatus, type Person, type Status } from "@/lib/status.ts";
import { isISODate, todayISO } from "@/lib/time.ts";

// no auth beyond the vpn allowlist in proxy.ts: anyone on the vpn can edit anyone
// fine for a team of 12, swap for entra sso if that ever stops being true

// actions return this instead of throwing, the client turns errors into toasts
export type ActionResult = { ok: true } | { ok: false; error: string };

// expected failures, message is written for the person clicking
class UserError extends Error {}

const shortId = () => randomUUID().slice(0, 8);
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

async function mustGet(id: string): Promise<Person> {
  const p = await getStore().getPerson(id);
  if (!p) throw new UserError("That person no longer exists. The page has been refreshed.");
  return p;
}

async function save(p: Person) {
  await getStore().putPerson({ ...p, overrides: prune(p.overrides, todayISO()) });
}

function refresh() {
  revalidatePath("/");
  revalidatePath("/people");
  revalidatePath("/p/[id]", "page");
}

// refresh either way, so a page that went stale (e.g. dev store wiped) heals itself on the next click
async function run(fn: () => Promise<void>): Promise<ActionResult> {
  try {
    await fn();
    return { ok: true };
  } catch (e) {
    if (e instanceof UserError) return { ok: false, error: e.message };
    console.error("[action]", e);
    const detail = process.env.NODE_ENV !== "production" && e instanceof Error ? ` (${e.message})` : "";
    return { ok: false, error: `Couldn't save that, check the server log.${detail}` };
  } finally {
    refresh();
  }
}

// ---------- board ----------

export async function setDayAction(personId: string, date: string, status: string): Promise<ActionResult> {
  return run(async () => {
    if (!isISODate(date)) throw new UserError("That date isn't valid.");
    if (status !== "default" && !isStatus(status)) throw new UserError("That status isn't valid.");
    const p = await mustGet(personId);
    await save(setDay(p, date, status as Status | "default", shortId()));
  });
}

export async function addRangeAction(fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const personId = str(fd, "person");
    const status = str(fd, "status");
    const start = str(fd, "start");
    const end = str(fd, "end") || start;
    const note = str(fd, "note").slice(0, 80);
    if (!isStatus(status)) throw new UserError("That status isn't valid.");
    if (!isISODate(start) || !isISODate(end)) throw new UserError("Pick a valid start and end date.");
    if (end < start) throw new UserError("The end date is before the start date.");

    const p = await mustGet(personId);
    p.overrides.push({ id: shortId(), status, start, end, note: note || undefined, createdAt: Date.now() });
    await save(p);
  });
}

export async function deleteOverrideAction(personId: string, overrideId: string): Promise<ActionResult> {
  return run(async () => {
    const p = await mustGet(personId);
    p.overrides = p.overrides.filter((o) => o.id !== overrideId);
    await save(p);
  });
}

// ---------- people ----------

export async function addPersonAction(fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const name = str(fd, "name").slice(0, 60);
    if (!name) throw new UserError("Enter a name.");
    await getStore().putPerson({ id: newPersonId(), name, weekly: [...DEFAULT_WEEKLY], overrides: [] });
  });
}

export async function saveScheduleAction(fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const p = await mustGet(str(fd, "id"));
    const name = str(fd, "name").slice(0, 60);
    const weekly = Array.from({ length: 7 }, (_, i) => str(fd, `d${i}`));
    if (!weekly.every(isStatus)) throw new UserError("One of the schedule days has an invalid status.");
    await save({ ...p, name: name || p.name, weekly: weekly as Status[] });
  });
}

export async function deletePersonAction(personId: string): Promise<ActionResult> {
  return run(async () => {
    await getStore().deletePerson(personId);
  });
}

export async function newDeviceAction(personId: string): Promise<ActionResult> {
  return run(async () => {
    const p = await mustGet(personId);
    // ascii only, it goes in an http header
    const who = p.name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 4);
    const secret = randomBytes(10).toString("hex").slice(0, 19);
    await getStore().putDevice(`${who}.light.${secret}`, personId);
  });
}

export async function revokeDeviceAction(token: string): Promise<ActionResult> {
  return run(async () => {
    await getStore().deleteDevice(token);
  });
}

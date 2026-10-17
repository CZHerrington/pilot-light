"use server";

import { randomBytes, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getStore } from "@/lib/store.ts";
import { prune, setDay } from "@/lib/resolve.ts";
import { DEFAULT_WEEKLY, isStatus, type Person, type Status } from "@/lib/status.ts";
import { isISODate, todayISO } from "@/lib/time.ts";

// no auth beyond the vpn allowlist in proxy.ts: anyone on the vpn can edit anyone
// fine for a team of 12, swap for entra sso if that ever stops being true

const shortId = () => randomUUID().slice(0, 8);
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

async function mustGet(id: string): Promise<Person> {
  const p = await getStore().getPerson(id);
  if (!p) throw new Error("person not found");
  return p;
}

async function save(p: Person) {
  await getStore().putPerson({ ...p, overrides: prune(p.overrides, todayISO()) });
}

function refresh() {
  revalidatePath("/");
  revalidatePath("/people");
}

// ---------- board ----------

export async function setDayAction(personId: string, date: string, status: string) {
  if (!isISODate(date)) throw new Error("bad date");
  if (status !== "default" && !isStatus(status)) throw new Error("bad status");
  const p = await mustGet(personId);
  await save(setDay(p, date, status as Status | "default", shortId()));
  refresh();
}

export async function addRangeAction(fd: FormData) {
  const personId = str(fd, "person");
  const status = str(fd, "status");
  const start = str(fd, "start");
  const end = str(fd, "end") || start;
  const note = str(fd, "note").slice(0, 80);
  if (!isStatus(status)) throw new Error("bad status");
  if (!isISODate(start) || !isISODate(end) || end < start) throw new Error("bad dates");

  const p = await mustGet(personId);
  p.overrides.push({ id: shortId(), status, start, end, note: note || undefined, createdAt: Date.now() });
  await save(p);
  refresh();
}

export async function deleteOverrideAction(personId: string, overrideId: string) {
  const p = await mustGet(personId);
  p.overrides = p.overrides.filter((o) => o.id !== overrideId);
  await save(p);
  refresh();
}

// ---------- people ----------

export async function addPersonAction(fd: FormData) {
  const name = str(fd, "name").slice(0, 60);
  if (!name) return;
  await getStore().putPerson({ id: shortId(), name, weekly: [...DEFAULT_WEEKLY], overrides: [] });
  refresh();
}

export async function saveScheduleAction(fd: FormData) {
  const p = await mustGet(str(fd, "id"));
  const name = str(fd, "name").slice(0, 60);
  const weekly = Array.from({ length: 7 }, (_, i) => str(fd, `d${i}`));
  if (!weekly.every(isStatus)) throw new Error("bad schedule");
  await save({ ...p, name: name || p.name, weekly: weekly as Status[] });
  refresh();
}

export async function deletePersonAction(personId: string) {
  await getStore().deletePerson(personId);
  refresh();
}

export async function newDeviceAction(personId: string) {
  await mustGet(personId);
  await getStore().putDevice(randomBytes(18).toString("base64url"), personId);
  refresh();
}

export async function revokeDeviceAction(token: string) {
  await getStore().deleteDevice(token);
  refresh();
}

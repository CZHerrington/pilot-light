import { after } from "next/server";
import { getStore } from "@/lib/store.ts";
import { resolve } from "@/lib/resolve.ts";
import { STATUS_META } from "@/lib/status.ts";
import { todayISO } from "@/lib/time.ts";

export const dynamic = "force-dynamic";

const text = (body: string, status = 200, extra: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...extra },
  });

// device contract: GET with "Authorization: Bearer <token>", 200 body is exactly RRGGBB
// anything else is a failure and the light goes stale on its own
export async function GET(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return text("unauthorized", 401);

  const store = getStore();
  const personId = await store.devicePerson(token);
  if (!personId) return text("unauthorized", 401);

  const person = await store.getPerson(personId);
  if (!person) return text("no such person", 404);

  const { status } = resolve(person, todayISO());

  // heartbeat after the response goes out, a failed write shouldn't fail the light
  after(() => store.touchDevice(token).catch(() => {}));

  return text(STATUS_META[status].led, 200, { "x-status": status });
}

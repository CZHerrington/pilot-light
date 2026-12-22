import { after } from "next/server";
import { getStore } from "@/lib/store.ts";
import { resolve } from "@/lib/resolve.ts";
import { STATUS_META } from "@/lib/status.ts";
import { todayISO } from "@/lib/time.ts";
import { honorsPoll, LEGACY_POLL_S, pollSeconds } from "@/lib/poll.ts";

export const dynamic = "force-dynamic";

const text = (body: string, status = 200, extra: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...extra },
  });

// device contract: GET with "Authorization: Bearer <token>", 200 body is exactly RRGGBB
// anything else is a failure and the light goes stale on its own
// x-poll (seconds until the next check) is advisory: office-light/2+ follows it, older firmware ignores it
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
  const led = STATUS_META[status].led;
  const poll = pollSeconds();
  // what this light will actually do, so the ui judges staleness against the right interval
  const expectEvery = honorsPoll(req.headers.get("user-agent")) ? poll : LEGACY_POLL_S;

  // heartbeat after the response goes out, a failed write shouldn't fail the light
  // records what we served, so the ui can tell when a light hasn't caught up to a change yet
  after(() => store.touchDevice(token, led, expectEvery).catch(() => {}));

  return text(led, 200, { "x-status": status, "x-poll": String(poll) });
}

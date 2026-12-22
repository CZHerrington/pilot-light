import { Redis } from "@upstash/redis";
import type { Person, Seen } from "./status.ts";

// three hashes, that's the whole schema:
//   ol:people  id    -> Person json
//   ol:devices token -> person id
//   ol:seen    token -> { at, led, poll } of the last poll
// per-person fields so two people editing at once don't stomp each other

const P = process.env.KV_PREFIX || "ol:";
const PEOPLE = P + "people";
const DEVICES = P + "devices";
const SEEN = P + "seen";

// leading letter on purpose: the redis client turns an all-digit string into a number on read,
// and then it stops matching the person it belongs to
export const newPersonId = (uuid: string = crypto.randomUUID()) => "p" + uuid.slice(0, 8);

export interface Store {
  listPeople(): Promise<Person[]>;
  getPerson(id: string): Promise<Person | null>;
  putPerson(p: Person): Promise<void>;
  deletePerson(id: string): Promise<void>;
  listDevices(): Promise<Record<string, string>>;
  devicePerson(token: string): Promise<string | null>;
  putDevice(token: string, personId: string): Promise<void>;
  deleteDevice(token: string): Promise<void>;
  touchDevice(token: string, led: string, poll: number): Promise<void>;
  lastSeen(): Promise<Record<string, Seen>>;
}

// entries written before the led was recorded are bare ms
export function normalizeSeen(raw: Record<string, Seen | number>): Record<string, Seen> {
  return Object.fromEntries(Object.entries(raw).map(([t, v]) => [t, typeof v === "number" ? { at: v } : v]));
}

function redisStore(redis: Redis): Store {
  return {
    async listPeople() {
      const all = (await redis.hgetall<Record<string, Person>>(PEOPLE)) ?? {};
      return Object.values(all).sort((a, b) => a.name.localeCompare(b.name));
    },
    async getPerson(id) {
      return (await redis.hget<Person>(PEOPLE, id)) ?? null;
    },
    async putPerson(p) {
      await redis.hset(PEOPLE, { [p.id]: p });
    },
    async deletePerson(id) {
      // take the person's devices down with them
      const devices = (await redis.hgetall<Record<string, string>>(DEVICES)) ?? {};
      const tokens = Object.keys(devices).filter((t) => devices[t] === id);
      const tx = redis.multi();
      tx.hdel(PEOPLE, id);
      if (tokens.length) {
        tx.hdel(DEVICES, ...tokens);
        tx.hdel(SEEN, ...tokens);
      }
      await tx.exec();
    },
    async listDevices() {
      return (await redis.hgetall<Record<string, string>>(DEVICES)) ?? {};
    },
    async devicePerson(token) {
      return (await redis.hget<string>(DEVICES, token)) ?? null;
    },
    async putDevice(token, personId) {
      await redis.hset(DEVICES, { [token]: personId });
    },
    async deleteDevice(token) {
      await redis.multi().hdel(DEVICES, token).hdel(SEEN, token).exec();
    },
    async touchDevice(token, led, poll) {
      await redis.hset(SEEN, { [token]: { at: Date.now(), led, poll } });
    },
    async lastSeen() {
      return normalizeSeen((await redis.hgetall<Record<string, Seen | number>>(SEEN)) ?? {});
    },
  };
}

// local dev without redis. dies with the process, and isn't shared across serverless instances
function memoryStore(): Store {
  const g = globalThis as unknown as { __olMem?: { people: Map<string, Person>; devices: Map<string, string>; seen: Map<string, Seen> } };
  const m = (g.__olMem ??= { people: new Map(), devices: new Map(), seen: new Map() });
  const clone = <T>(v: T): T => structuredClone(v);
  return {
    async listPeople() {
      return [...m.people.values()].map(clone).sort((a, b) => a.name.localeCompare(b.name));
    },
    async getPerson(id) {
      const p = m.people.get(id);
      return p ? clone(p) : null;
    },
    async putPerson(p) {
      m.people.set(p.id, clone(p));
    },
    async deletePerson(id) {
      m.people.delete(id);
      for (const [t, pid] of m.devices) {
        if (pid === id) {
          m.devices.delete(t);
          m.seen.delete(t);
        }
      }
    },
    async listDevices() {
      return Object.fromEntries(m.devices);
    },
    async devicePerson(token) {
      return m.devices.get(token) ?? null;
    },
    async putDevice(token, personId) {
      m.devices.set(token, personId);
    },
    async deleteDevice(token) {
      m.devices.delete(token);
      m.seen.delete(token);
    },
    async touchDevice(token, led, poll) {
      m.seen.set(token, { at: Date.now(), led, poll });
    },
    async lastSeen() {
      return Object.fromEntries(m.seen);
    },
  };
}

let cached: Store | undefined;

export function getStore(): Store {
  if (cached) return cached;
  // vercel's upstash integration sets KV_*, a direct upstash setup sets UPSTASH_*
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    cached = redisStore(new Redis({ url, token }));
  } else if (process.env.NODE_ENV !== "production" || process.env.ALLOW_MEMORY_STORE === "1") {
    console.warn("[store] no redis env, using in-memory store");
    cached = memoryStore();
  } else {
    // a board that silently forgets everything on cold start is worse than an error
    throw new Error("no redis configured: set KV_REST_API_URL/KV_REST_API_TOKEN (or ALLOW_MEMORY_STORE=1 to test)");
  }
  return cached;
}

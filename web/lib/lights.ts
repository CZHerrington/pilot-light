import { resolve } from "./resolve.ts";
import { LEGACY_POLL_S, staleAfterMs } from "./poll.ts";
import { STATUSES, STATUS_META, type Person, type Seen, type Status } from "./status.ts";

// per-light sync state, shared by the header readout and the person page

export interface Light {
  token: string;
  personId: string;
  name: string;
  at?: number;
  poll: number; // seconds between checks it was last told to use
  fresh: boolean; // polled recently enough to trust
  expected: Status; // what it should show today
  showing?: Status; // what it was last served, unknown for old entries
  pending: boolean; // fresh, but was last served something else. catches up on its next poll
}

export function ledStatus(led: string | undefined): Status | undefined {
  return STATUSES.find((s) => STATUS_META[s].led === led);
}

export function lights(
  devices: Record<string, string>,
  seen: Record<string, Seen>,
  people: Person[],
  today: string,
  now: number,
): Light[] {
  const byId = new Map(people.map((p) => [p.id, p]));
  return Object.entries(devices)
    .map(([token, personId]) => {
      const p = byId.get(personId);
      const s = seen[token];
      const poll = s?.poll ?? LEGACY_POLL_S;
      const fresh = !!s && now - s.at < staleAfterMs(poll);
      const expected: Status = p ? resolve(p, today).status : "off";
      return {
        token,
        personId,
        name: p?.name ?? "unknown",
        at: s?.at,
        poll,
        fresh,
        expected,
        showing: ledStatus(s?.led),
        pending: fresh && !!s?.led && s.led !== STATUS_META[expected].led,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

import { getStore } from "@/lib/store.ts";
import { resolve } from "@/lib/resolve.ts";
import { DEVICE_STALE_MS, STATUS_META, type Person } from "@/lib/status.ts";
import { ago, todayISO } from "@/lib/time.ts";

// header readout: one tick per paired light, lit in the color it should be showing if it synced recently
// lives in the layout, so a store failure renders nothing instead of taking every page down
export async function DeviceSync() {
  let devices: Record<string, string>, seen: Record<string, number>, people: Person[];
  try {
    const store = getStore();
    [devices, seen, people] = await Promise.all([store.listDevices(), store.lastSeen(), store.listPeople()]);
  } catch (e) {
    console.error("[sync] couldn't load devices", e);
    return null;
  }

  const now = Date.now();
  const today = todayISO();
  const byId = new Map(people.map((p) => [p.id, p]));
  const lights = Object.entries(devices)
    .map(([token, personId]) => {
      const p = byId.get(personId);
      const at = seen[token];
      return {
        token,
        name: p?.name ?? "unknown",
        at,
        fresh: !!at && now - at < DEVICE_STALE_MS,
        status: p ? resolve(p, today).status : "off",
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  if (lights.length === 0) return null;

  const fresh = lights.filter((l) => l.fresh).length;
  const last = Math.max(...lights.map((l) => l.at ?? 0));
  const health = fresh === lights.length ? "ok" : fresh === 0 ? "bad" : "warn";

  return (
    <div className="sync" data-health={health} aria-label={`${fresh} of ${lights.length} lights synced, last ${ago(last, now)}`}>
      <span className="sync-dot" />
      <span className="sync-count">
        <b>{fresh}</b>/{lights.length}
      </span>
      <span className="sync-label">synced</span>
      <span className="sync-ticks">
        {lights.map((l) => (
          <i
            key={l.token}
            data-fresh={l.fresh || undefined}
            style={{ "--c": STATUS_META[l.status].ui } as React.CSSProperties}
            title={`${l.name} · ${l.fresh ? STATUS_META[l.status].label : "not syncing"} · ${ago(l.at, now)}`}
          />
        ))}
      </span>
      <span className="sync-last">{ago(last, now)}</span>
    </div>
  );
}

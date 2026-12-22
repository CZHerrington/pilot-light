import { getStore } from "@/lib/store.ts";
import { lights } from "@/lib/lights.ts";
import { STATUS_META, type Seen, type Person } from "@/lib/status.ts";
import { ago, todayISO } from "@/lib/time.ts";

// header readout: one tick per paired light, lit in the color it should be showing if it synced recently
// a tick pulses while its light is still showing an older color than the schedule says
// lives in the layout, so a store failure renders nothing instead of taking every page down
export async function DeviceSync() {
  let devices: Record<string, string>, seen: Record<string, Seen>, people: Person[];
  try {
    const store = getStore();
    [devices, seen, people] = await Promise.all([store.listDevices(), store.lastSeen(), store.listPeople()]);
  } catch (e) {
    console.error("[sync] couldn't load devices", e);
    return null;
  }

  const now = Date.now();
  const all = lights(devices, seen, people, todayISO(), now);
  if (all.length === 0) return null;

  const fresh = all.filter((l) => l.fresh).length;
  const last = Math.max(...all.map((l) => l.at ?? 0));
  const health = fresh === all.length ? "ok" : fresh === 0 ? "bad" : "warn";

  return (
    <div className="sync" data-health={health} aria-label={`${fresh} of ${all.length} lights synced, last ${ago(last, now)}`}>
      <span className="sync-dot" />
      <span className="sync-count">
        <b>{fresh}</b>/{all.length}
      </span>
      <span className="sync-label">synced</span>
      <span className="sync-ticks">
        {all.map((l) => (
          <i
            key={l.token}
            data-fresh={l.fresh || undefined}
            data-pending={l.pending || undefined}
            style={{ "--c": STATUS_META[l.expected].ui } as React.CSSProperties}
            title={`${l.name} · ${
              !l.fresh ? "not syncing" : l.pending ? `switching to ${STATUS_META[l.expected].label}` : STATUS_META[l.expected].label
            } · ${ago(l.at, now)}`}
          />
        ))}
      </span>
      <span className="sync-last">{ago(last, now)}</span>
    </div>
  );
}

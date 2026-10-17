import { addPersonAction, deletePersonAction, newDeviceAction, revokeDeviceAction, saveScheduleAction } from "../actions.ts";
import { ConfirmSubmit } from "../ui.tsx";
import { getStore } from "@/lib/store.ts";
import { STATUSES, STATUS_META } from "@/lib/status.ts";

export const dynamic = "force-dynamic";

// display mon..sun, stored sun..sat
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function ago(ms: number | undefined): string {
  if (!ms) return "never";
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}

export default async function People() {
  const store = getStore();
  const [people, devices, seen] = await Promise.all([store.listPeople(), store.listDevices(), store.lastSeen()]);
  const stale = Date.now() - 30 * 60 * 1000; // missed ~3 polls

  return (
    <>
      <section>
        <h2>Add person</h2>
        <form action={addPersonAction} className="range">
          <input name="name" placeholder="name" required maxLength={60} />
          <button type="submit">Add</button>
        </form>
      </section>

      {people.map((p) => {
        const tokens = Object.keys(devices).filter((t) => devices[t] === p.id);
        return (
          <section key={p.id} className="person">
            <form action={saveScheduleAction} className="schedule">
              <input type="hidden" name="id" value={p.id} />
              <input name="name" defaultValue={p.name} aria-label="name" className="name" />
              <div className="week">
                {ORDER.map((i) => (
                  <label key={i}>
                    <span>{DAY[i]}</span>
                    <select name={`d${i}`} defaultValue={p.weekly[i]}>
                      {STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {STATUS_META[s].label}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <button type="submit">Save</button>
            </form>

            <div className="devices">
              <h3>Lights</h3>
              {tokens.length === 0 && <p className="hint">No light paired.</p>}
              <ul>
                {tokens.map((t) => (
                  <li key={t}>
                    <code>{t}</code>
                    <span className={(seen[t] ?? 0) < stale ? "bad" : "ok"}>{ago(seen[t])}</span>
                    <form action={revokeDeviceAction.bind(null, t)}>
                      <ConfirmSubmit message="Revoke this token? That light goes stale on its next poll.">revoke</ConfirmSubmit>
                    </form>
                  </li>
                ))}
              </ul>
              <form action={newDeviceAction.bind(null, p.id)}>
                <button type="submit" className="link">+ new device token</button>
              </form>
            </div>

            <form action={deletePersonAction.bind(null, p.id)} className="del">
              <ConfirmSubmit message={`Delete ${p.name} and their lights?`}>delete person</ConfirmSubmit>
            </form>
          </section>
        );
      })}
    </>
  );
}

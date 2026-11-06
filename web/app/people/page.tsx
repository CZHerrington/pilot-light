import { addPersonAction, deletePersonAction, newDeviceAction, revokeDeviceAction, saveScheduleAction } from "../actions.ts";
import { ActionForm, ConfirmSubmit } from "../ui.tsx";
import { getStore } from "@/lib/store.ts";
import { DEVICE_STALE_MS, STATUSES, STATUS_META } from "@/lib/status.ts";
import { ago } from "@/lib/time.ts";

export const dynamic = "force-dynamic";

// display mon..sun, stored sun..sat
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default async function People() {
  const store = getStore();
  const [people, devices, seen] = await Promise.all([store.listPeople(), store.listDevices(), store.lastSeen()]);
  const stale = Date.now() - DEVICE_STALE_MS;

  return (
    <>
      <section>
        <h2>Add person</h2>
        <ActionForm action={addPersonAction} className="range" resetOnSuccess>
          <input name="name" placeholder="name" required maxLength={60} />
          <button type="submit">Add</button>
        </ActionForm>
      </section>

      {people.map((p) => {
        const tokens = Object.keys(devices).filter((t) => devices[t] === p.id);
        return (
          <section key={p.id} className="person">
            <ActionForm action={saveScheduleAction} className="schedule">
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
            </ActionForm>

            <div className="devices">
              <h3>Lights</h3>
              {tokens.length === 0 && <p className="hint">No light paired.</p>}
              <ul>
                {tokens.map((t) => (
                  <li key={t}>
                    <code>{t}</code>
                    <span className={(seen[t] ?? 0) < stale ? "bad" : "ok"}>{ago(seen[t])}</span>
                    <ActionForm action={revokeDeviceAction.bind(null, t)}>
                      <ConfirmSubmit message="Revoke this token? That light goes stale on its next poll.">revoke</ConfirmSubmit>
                    </ActionForm>
                  </li>
                ))}
              </ul>
              <ActionForm action={newDeviceAction.bind(null, p.id)}>
                <button type="submit" className="link">+ new device token</button>
              </ActionForm>
            </div>

            <ActionForm action={deletePersonAction.bind(null, p.id)} className="del">
              <ConfirmSubmit message={`Delete ${p.name} and their lights?`}>delete person</ConfirmSubmit>
            </ActionForm>
          </section>
        );
      })}
    </>
  );
}

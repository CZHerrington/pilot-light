import Link from "next/link";
import { addPersonAction, deletePersonAction, newDeviceAction, revokeDeviceAction } from "../actions.ts";
import { ActionForm, ConfirmSubmit } from "../ui.tsx";
import { ScheduleForm } from "../parts.tsx";
import { getStore } from "@/lib/store.ts";
import { staleAfterMs } from "@/lib/poll.ts";
import { ago } from "@/lib/time.ts";

export const dynamic = "force-dynamic";

export default async function People() {
  const store = getStore();
  const [people, devices, seen] = await Promise.all([store.listPeople(), store.listDevices(), store.lastSeen()]);
  const now = Date.now();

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
            <ScheduleForm p={p} />
            <p className="hint">
              <Link href={`/p/${p.id}`}>{p.name}’s page →</Link>
            </p>

            <div className="devices">
              <h3>Lights</h3>
              {tokens.length === 0 && <p className="hint">No light paired.</p>}
              <ul>
                {tokens.map((t) => (
                  <li key={t}>
                    <code>{t}</code>
                    <span className={now - (seen[t]?.at ?? 0) < staleAfterMs(seen[t]?.poll) ? "ok" : "bad"}>{ago(seen[t]?.at)}</span>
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

import Link from "next/link";
import { addRangeAction, deleteOverrideAction } from "./actions.ts";
import { ActionForm, CellSelect } from "./ui.tsx";
import { getStore } from "@/lib/store.ts";
import { resolve } from "@/lib/resolve.ts";
import { STATUSES, STATUS_META, type Status } from "@/lib/status.ts";
import { addDays, isISODate, mondayOf, shortLabel, todayISO, weekdayOf } from "@/lib/time.ts";

export const dynamic = "force-dynamic";

export default async function Board({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const { week } = await searchParams;
  const today = todayISO();
  const monday = mondayOf(isISODate(week) ? week : today);
  const days = [0, 1, 2, 3, 4].map((i) => addDays(monday, i));
  const people = await getStore().listPeople();

  const counts = new Map<Status, number>();
  for (const p of people) {
    const s = resolve(p, today).status;
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }

  const upcoming = people
    .flatMap((p) => p.overrides.filter((o) => o.end >= today).map((o) => ({ p, o })))
    .sort((a, b) => a.o.start.localeCompare(b.o.start) || a.p.name.localeCompare(b.p.name));

  if (people.length === 0) {
    return (
      <p className="empty">
        Nobody here yet. <Link href="/people">Add people</Link> first.
      </p>
    );
  }

  return (
    <>
      <section className="today">
        <h2>Today</h2>
        <ul>
          {STATUSES.filter((s) => counts.get(s)).map((s) => (
            <li key={s} style={{ "--c": STATUS_META[s].ui } as React.CSSProperties}>
              <b>{counts.get(s)}</b> {STATUS_META[s].label.toLowerCase()}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <nav className="weeknav">
          <Link href={`/?week=${addDays(monday, -7)}`}>← prev</Link>
          <span>Week of {shortLabel(monday)}</span>
          <Link href={`/?week=${addDays(monday, 7)}`}>next →</Link>
          {monday !== mondayOf(today) && <Link href="/">this week</Link>}
        </nav>
        <div className="gridwrap">
          <table className="grid">
            <thead>
              <tr>
                <th />
                {days.map((d) => (
                  <th key={d} data-today={d === today || undefined}>
                    {shortLabel(d)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.id}>
                  <th scope="row">{p.name}</th>
                  {days.map((d) => {
                    const r = resolve(p, d);
                    return (
                      <td key={d} data-today={d === today || undefined}>
                        <CellSelect
                          personId={p.id}
                          date={d}
                          status={r.status}
                          scheduled={p.weekly[weekdayOf(d)]}
                          isOverride={!!r.override}
                          label={`${p.name}, ${d}`}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint">Change a cell to override that day. Pick “(usual)” to go back to the schedule. Outlined cells are overrides.</p>
      </section>

      <section>
        <h2>Add a stretch</h2>
        <ActionForm action={addRangeAction} className="range" resetOnSuccess>
          <select name="person" required>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select name="status" defaultValue="out">
            {STATUSES.filter((s) => s !== "off").map((s) => (
              <option key={s} value={s}>
                {STATUS_META[s].label}
              </option>
            ))}
          </select>
          <input type="date" name="start" required defaultValue={today} />
          <input type="date" name="end" defaultValue={today} />
          <input name="note" placeholder="note (optional)" maxLength={80} />
          <button type="submit">Add</button>
        </ActionForm>
      </section>

      {upcoming.length > 0 && (
        <section>
          <h2>Current &amp; upcoming</h2>
          <ul className="upcoming">
            {upcoming.map(({ p, o }) => (
              <li key={p.id + o.id}>
                <span className="dot" style={{ "--c": STATUS_META[o.status].ui } as React.CSSProperties} />
                <span>
                  <b>{p.name}</b> · {STATUS_META[o.status].label} · {o.start === o.end ? shortLabel(o.start) : `${shortLabel(o.start)} → ${shortLabel(o.end)}`}
                  {o.note && <em> · {o.note}</em>}
                </span>
                <ActionForm action={deleteOverrideAction.bind(null, p.id, o.id)}>
                  <button type="submit" className="link">remove</button>
                </ActionForm>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

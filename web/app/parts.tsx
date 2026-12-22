import { addRangeAction, deleteOverrideAction, saveScheduleAction } from "./actions.ts";
import { ActionForm } from "./ui.tsx";
import { STATUSES, STATUS_META, type Override, type Person } from "@/lib/status.ts";
import { shortLabel } from "@/lib/time.ts";

// server-rendered pieces shared by the board, /people and the person page

// display mon..sun, stored sun..sat
const ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function ScheduleForm({ p }: { p: Person }) {
  return (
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
  );
}

// one person = fixed, no picker
export function RangeForm({ people, today }: { people: Person[]; today: string }) {
  return (
    <ActionForm action={addRangeAction} className="range" resetOnSuccess>
      {people.length === 1 ? (
        <input type="hidden" name="person" value={people[0].id} />
      ) : (
        <select name="person" required>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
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
  );
}

export function UpcomingList({ items, showName = true }: { items: { p: Person; o: Override }[]; showName?: boolean }) {
  return (
    <ul className="upcoming">
      {items.map(({ p, o }) => (
        <li key={p.id + o.id}>
          <span className="dot" style={{ "--c": STATUS_META[o.status].ui } as React.CSSProperties} />
          <span>
            {showName && <b>{p.name} · </b>}
            {STATUS_META[o.status].label} · {o.start === o.end ? shortLabel(o.start) : `${shortLabel(o.start)} → ${shortLabel(o.end)}`}
            {o.note && <em> · {o.note}</em>}
          </span>
          <ActionForm action={deleteOverrideAction.bind(null, p.id, o.id)}>
            <button type="submit" className="link">remove</button>
          </ActionForm>
        </li>
      ))}
    </ul>
  );
}

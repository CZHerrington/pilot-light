import { notFound } from "next/navigation";
import { CellSelect } from "../../ui.tsx";
import { RangeForm, ScheduleForm, UpcomingList } from "../../parts.tsx";
import { getStore } from "@/lib/store.ts";
import { lights, type Light } from "@/lib/lights.ts";
import { resolve } from "@/lib/resolve.ts";
import { STATUS_META } from "@/lib/status.ts";
import { addDays, ago, shortLabel, todayISO, weekdayOf } from "@/lib/time.ts";

export const dynamic = "force-dynamic";

// one person on one screen, sized for a phone: their light, the next two weeks, stretches, usual week
// same actions and components as the board, nothing new server-side

const DAYS_AHEAD = 14;

export default async function PersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const store = getStore();
  const [p, devices, seen] = await Promise.all([store.getPerson(id), store.listDevices(), store.lastSeen()]);
  if (!p) notFound();

  const today = todayISO();
  const now = Date.now();
  const mine = lights(devices, seen, [p], today, now).filter((l) => l.personId === p.id);
  // weekdays, plus any weekend day that isn't plain off
  const days = Array.from({ length: DAYS_AHEAD }, (_, i) => addDays(today, i)).filter((d) => {
    const wd = weekdayOf(d);
    return (wd !== 0 && wd !== 6) || resolve(p, d).status !== "off";
  });
  const upcoming = p.overrides
    .filter((o) => o.end >= today)
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((o) => ({ p, o }));

  return (
    <>
      <h2 className="who">{p.name}</h2>

      <section>
        <h2>Light</h2>
        {mine.length === 0 ? (
          <p className="hint">No light paired.</p>
        ) : (
          <ul className="lights">
            {mine.map((l) => (
              <LightLine key={l.token} l={l} now={now} />
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2>Next two weeks</h2>
        <ul className="days">
          {days.map((d) => {
            const r = resolve(p, d);
            return (
              <li key={d} data-today={d === today || undefined} data-monday={weekdayOf(d) === 1 || undefined}>
                <span>{d === today ? "Today" : shortLabel(d)}</span>
                <CellSelect
                  personId={p.id}
                  date={d}
                  status={r.status}
                  scheduled={p.weekly[weekdayOf(d)]}
                  isOverride={!!r.override}
                  label={`${p.name}, ${d}`}
                />
              </li>
            );
          })}
        </ul>
      </section>

      <section>
        <h2>Add a stretch</h2>
        <RangeForm people={[p]} today={today} />
      </section>

      {upcoming.length > 0 && (
        <section>
          <h2>Current &amp; upcoming</h2>
          <UpcomingList items={upcoming} showName={false} />
        </section>
      )}

      <section>
        <h2>Usual week</h2>
        <ScheduleForm p={p} />
      </section>
    </>
  );
}

// the next check comes at most one interval from now
function within(pollS: number): string {
  return pollS < 60 ? `within ${pollS}s` : `within ${Math.round(pollS / 60)} min`;
}

function LightLine({ l, now }: { l: Light; now: number }) {
  const want = STATUS_META[l.expected];
  if (!l.fresh) {
    return (
      <li>
        <span className="bad">Not syncing</span> · last check {ago(l.at, now)}
      </li>
    );
  }
  if (l.pending) {
    return (
      <li>
        <span className="dot" style={{ "--c": want.ui } as React.CSSProperties} />
        <span>
          <span className="warn">Updating</span> · still {l.showing ? STATUS_META[l.showing].label.toLowerCase() : "on the old color"}, switches to{" "}
          <b>{want.label.toLowerCase()}</b> {within(l.poll)}
        </span>
      </li>
    );
  }
  return (
    <li>
      <span className="dot" style={{ "--c": want.ui } as React.CSSProperties} />
      <span>
        <span className="ok">{want.label}</span> · checked {ago(l.at, now)}
      </span>
    </li>
  );
}

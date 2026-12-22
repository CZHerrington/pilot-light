"use client";

import { useTransition } from "react";
import { setDayAction, type ActionResult } from "./actions.ts";
import { toast } from "./toast.tsx";
import { STATUSES, STATUS_META, type Status } from "@/lib/status.ts";

// run an action and toast on failure. a throw here means the request itself died: offline, server down,
// or a tab left open across a deploy calling an action the new build doesn't have
async function call(fn: () => Promise<ActionResult>): Promise<ActionResult> {
  let r: ActionResult;
  try {
    r = await fn();
  } catch {
    r = { ok: false, error: "Couldn't save. Reload the page and try again." };
  }
  if (!r.ok) toast(r.error);
  return r;
}

// form that submits to a server action and toasts errors instead of crashing the page
// needs js, unlike a plain <form action>, which is the price of seeing the error
export function ActionForm(props: {
  action: (fd: FormData) => Promise<ActionResult>;
  resetOnSuccess?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const [pending, start] = useTransition();
  return (
    <form
      className={props.className}
      data-pending={pending || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        start(async () => {
          const r = await call(() => props.action(fd));
          if (r.ok && props.resetOnSuccess) form.reset();
        });
      }}
    >
      {props.children}
    </form>
  );
}

// one board cell: colored select, change = save
export function CellSelect(props: {
  personId: string;
  date: string;
  status: Status;
  scheduled: Status;
  isOverride: boolean;
  label: string;
}) {
  const [pending, start] = useTransition();
  const value = props.isOverride ? props.status : "default";
  return (
    <select
      // keyed on value so it resets to server truth after revalidate
      key={value}
      aria-label={props.label}
      className="cell"
      data-pending={pending || undefined}
      data-override={props.isOverride || undefined}
      style={{ "--c": STATUS_META[props.status].ui } as React.CSSProperties}
      defaultValue={value}
      disabled={pending}
      onChange={(e) => {
        const el = e.currentTarget;
        const next = el.value;
        start(async () => {
          const r = await call(() => setDayAction(props.personId, props.date, next));
          // key didn't change, so put the old value back by hand
          if (!r.ok) el.value = value;
        });
      }}
    >
      <option value="default">{STATUS_META[props.scheduled].label} (usual)</option>
      {STATUSES.map((s) => (
        <option key={s} value={s}>
          {STATUS_META[s].label}
        </option>
      ))}
    </select>
  );
}

// submit button that asks first, for the destructive ones
export function ConfirmSubmit({ children, message }: { children: React.ReactNode; message: string }) {
  return (
    <button
      type="submit"
      className="danger"
      onClick={(e) => {
        if (!confirm(message)) e.preventDefault();
      }}
    >
      {children}
    </button>
  );
}

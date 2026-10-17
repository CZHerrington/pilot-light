"use client";

import { useTransition } from "react";
import { setDayAction } from "./actions.ts";
import { STATUSES, STATUS_META, type Status } from "@/lib/status.ts";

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
        const next = e.currentTarget.value;
        start(() => setDayAction(props.personId, props.date, next));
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

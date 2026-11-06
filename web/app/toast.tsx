"use client";

import { useSyncExternalStore } from "react";

// tiny module-level toast store, no provider needed. toast() works from any client code

type Toast = { id: number; message: string };

const LIFE_MS = 7000;
const EMPTY: Toast[] = [];
let toasts: Toast[] = EMPTY;
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function toast(message: string) {
  const id = nextId++;
  // same message twice in a row (double click, retry) just restarts instead of stacking
  toasts = [...toasts.filter((t) => t.message !== message), { id, message }].slice(-4);
  emit();
  setTimeout(() => dismiss(id), LIFE_MS);
}

export function Toaster() {
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => toasts,
    () => EMPTY,
  );
  return (
    <div className="toasts" aria-live="assertive">
      {list.map((t) => (
        <div key={t.id} className="toast" role="alert" style={{ "--life": `${LIFE_MS}ms` } as React.CSSProperties}>
          <span className="toast-kind">Error</span>
          <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            ×
          </button>
          <p>{t.message}</p>
        </div>
      ))}
    </div>
  );
}

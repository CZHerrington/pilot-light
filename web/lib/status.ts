// single source of truth for statuses and colors
// led = what the esp32 gets (pure channels look best on ws2812), ui = what humans see on the board

export const STATUSES = ["office", "remote", "out", "conference", "off"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_META: Record<Status, { label: string; led: string; ui: string }> = {
  office: { label: "In office", led: "0000FF", ui: "#3768e8" },
  remote: { label: "Remote", led: "00FF00", ui: "#1f9d55" },
  // sick and pto are deliberately one status, nobody needs their sick days on display
  out: { label: "Out", led: "FF0000", ui: "#d23f3f" },
  // ws2812 "yellow" at ffff00 reads lime, pull green down for amber
  conference: { label: "Conference", led: "FF8000", ui: "#d99400" },
  off: { label: "Off", led: "000000", ui: "#8a8f98" },
};

export function isStatus(v: unknown): v is Status {
  return typeof v === "string" && (STATUSES as readonly string[]).includes(v);
}

export interface Override {
  id: string;
  status: Status;
  start: string; // yyyy-mm-dd, inclusive
  end: string; // yyyy-mm-dd, inclusive
  note?: string;
  createdAt: number;
}

export interface Person {
  id: string;
  name: string;
  weekly: Status[]; // 7 entries, index 0 = sunday (matches Date.getUTCDay)
  overrides: Override[]; // later entries win
}

export const DEFAULT_WEEKLY: Status[] = ["off", "office", "office", "office", "office", "office", "off"];

// last poll per device: when, the color it was handed, and how long it was told to wait (lib/poll.ts)
// led and poll are missing on entries written before they were recorded
export interface Seen {
  at: number;
  led?: string;
  poll?: number;
}

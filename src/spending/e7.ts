import { KrakenError } from "../client.js";

/** Economy 7 night window in minutes after 00:00 GMT. endMin < startMin means the window crosses midnight. */
export interface NightWindow {
  startMin: number;
  endMin: number;
}

/** Parse "HH:MM-HH:MM" (GMT, all year) from OCTOPUS_E7_NIGHT. */
export function parseNightWindow(value: string): NightWindow {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(value.trim());
  const bad = () =>
    new KrakenError(
      `Invalid OCTOPUS_E7_NIGHT "${value}": use HH:MM-HH:MM in GMT (UTC) all year, e.g. 00:30-07:30.`,
    );
  if (!m) throw bad();
  const [h1, m1, h2, m2] = m.slice(1).map(Number);
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) throw bad();
  const w = { startMin: h1 * 60 + m1, endMin: h2 * 60 + m2 };
  if (w.startMin === w.endMin) throw bad();
  return w;
}

/** Whether a half-hour starting at `start` falls in the night window, using UTC (GMT) minutes all year. */
export function isNight(start: Date, w: NightWindow): boolean {
  const m = start.getUTCHours() * 60 + start.getUTCMinutes();
  return w.startMin < w.endMin ? m >= w.startMin && m < w.endMin : m >= w.startMin || m < w.endMin;
}

export function formatNightWindow(w: NightWindow): string {
  const f = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  return `${f(w.startMin)}-${f(w.endMin)}`;
}

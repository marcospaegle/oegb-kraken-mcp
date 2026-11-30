/** Europe/London calendar helpers. Local dates are "YYYY-MM-DD" strings; instants are epoch milliseconds. */

export const HALF_HOUR_MS = 30 * 60 * 1000;

const parts = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Minutes London is ahead of UTC at instant t (0 in GMT, 60 in BST). */
export function londonOffsetMin(t: number): number {
  const p: Record<string, number> = {};
  for (const { type, value } of parts.formatToParts(new Date(t))) p[type] = Number(value);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(t / 1000) * 1000) / 60000);
}

/** The London calendar date containing instant t. */
export function localDate(t: number): string {
  return new Date(t + londonOffsetMin(t) * 60000).toISOString().slice(0, 10);
}

/** The instant of London midnight at the start of a local date. UK clocks change at 01:00 UTC, so midnight is never ambiguous. */
export function localMidnight(date: string): number {
  const utc = Date.parse(`${date}T00:00:00Z`);
  return utc - londonOffsetMin(utc) * 60000;
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function addMonths(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

/** The Monday on or before a local date. */
export function weekStart(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(date, -((dow + 6) % 7));
}

export function monthStart(date: string): string {
  return `${date.slice(0, 8)}01`;
}

/** ISO 8601 in London time, like the API: "2026-10-01T00:00:00+01:00" in BST, "2026-11-01T00:00:00Z" in GMT. */
export function formatLocal(t: number): string {
  const off = londonOffsetMin(t);
  const local = new Date(t + off * 60000).toISOString().slice(0, 19);
  if (off === 0) return `${local}Z`;
  const sign = off > 0 ? "+" : "-";
  const a = Math.abs(off);
  return `${local}${sign}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

/** Parse ISO 8601. Strings without Z or an offset are read as Europe/London, as the API does. Returns NaN if invalid. */
export function parseLondon(s: string): number {
  const v = s.trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(v)) return Date.parse(v);
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/.exec(v);
  if (!m) return NaN;
  const [, y, mo, d, h = "0", mi = "0", se = "0"] = m;
  const asUtc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se);
  if (Number.isNaN(asUtc)) return NaN;
  const guess = asUtc - londonOffsetMin(asUtc) * 60000;
  return asUtc - londonOffsetMin(guess) * 60000;
}

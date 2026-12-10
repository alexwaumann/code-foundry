/**
 * internal/command/snooze_time.go: parseSnoozeUntil and formatSnoozeTime, in this process's
 * local zone (the daemon's is its own).
 */
import { goQuote } from "./invoke";

/** SnoozeUntilHelp. */
export const SNOOZE_UNTIL_HELP = "a duration (1h, 3h, 90m, 1h30m), tomorrow, next-week, a weekday (mon..sun), a date (2026-10-20, 9:00 AM), a local date and time (2026-10-20 14:00) or RFC 3339";

const SNOOZE_HOUR = 9;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const UNITS: Record<string, number> = { ns: 1e-6, us: 1e-3, "µs": 1e-3, "μs": 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

/** time.ParseDuration, in milliseconds; undefined when it does not parse. */
export function parseGoDuration(s: string): number | undefined {
  let rest = s;
  let sign = 1;
  if (rest.startsWith("-") || rest.startsWith("+")) {
    if (rest[0] === "-") sign = -1;
    rest = rest.slice(1);
  }
  if (rest === "0") return 0;
  if (rest === "") return undefined;
  let total = 0;
  while (rest !== "") {
    const m = /^(\d*\.?\d*)(ns|us|µs|μs|ms|s|m|h)/.exec(rest);
    if (!m || m[1] === "" || m[1] === ".") return undefined;
    total += Number(m[1]) * (UNITS[m[2] ?? ""] ?? 0);
    rest = rest.slice(m[0].length);
  }
  return sign * total;
}

/** A local wall time (Date's own local arithmetic moves a time in a spring-forward gap forward). */
function wallTime(y: number, mo: number, d: number, h: number, mi: number): Date {
  return new Date(y, mo, d, h, mi, 0, 0);
}

/** parseSnoozeDate: RFC 3339, a local date and time, or a local date (9:00 AM). */
function parseSnoozeDate(s: string): Date | undefined {
  const rfc = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(s.toUpperCase());
  if (rfc) {
    const t = new Date(s.toUpperCase());
    return Number.isNaN(t.getTime()) ? undefined : t;
  }
  const dt = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(s);
  if (dt) return wallTime(Number(dt[1]), Number(dt[2]) - 1, Number(dt[3]), Number(dt[4]), Number(dt[5]));
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (d) return wallTime(Number(d[1]), Number(d[2]) - 1, Number(d[3]), SNOOZE_HOUR, 0);
  return undefined;
}

/** parseSnoozeUntil: until as an absolute time after now, or the daemon's error. */
export function parseSnoozeUntil(s: string, now: Date): Date {
  const input = s.trim().toLowerCase();
  if (input === "") throw new Error(`invalid snooze time: empty; want ${SNOOZE_UNTIL_HELP}`);
  const day = (offset: number) => wallTime(now.getFullYear(), now.getMonth(), now.getDate() + offset, SNOOZE_HOUR, 0);
  const daysUntil = (wd: number) => {
    const d = (wd - now.getDay() + 7) % 7;
    return d === 0 ? 7 : d;
  };
  let t: Date;
  const wd = WEEKDAYS.findIndex((w) => w === input || w.slice(0, 3) === input);
  if (input === "tomorrow") t = day(1);
  else if (["next-week", "next week", "nextweek"].includes(input)) t = day(daysUntil(1));
  else if (wd >= 0) t = day(daysUntil(wd));
  else {
    const dur = parseGoDuration(input);
    if (dur !== undefined) {
      if (dur <= 0) throw new Error(`invalid snooze time: duration ${goQuote(s)} is not positive`);
      t = new Date(now.getTime() + dur);
    } else {
      const parsed = parseSnoozeDate(s.trim());
      if (!parsed) throw new Error(`invalid snooze time: ${goQuote(s)}; want ${SNOOZE_UNTIL_HELP}`);
      t = parsed;
    }
  }
  if (t.getTime() <= now.getTime()) throw new Error(`invalid snooze time: ${formatSnoozeTime(t, now)} is in the past`);
  return t;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** formatSnoozeTime: "Thu Oct 15 9:00 AM", with the year when it is not now's. */
export function formatSnoozeTime(t: Date, now: Date): string {
  const h = t.getHours() % 12 === 0 ? 12 : t.getHours() % 12;
  const clock = `${String(h)}:${String(t.getMinutes()).padStart(2, "0")} ${t.getHours() < 12 ? "AM" : "PM"}`;
  const date = `${DAYS[t.getDay()] ?? ""} ${MONTHS[t.getMonth()] ?? ""} ${String(t.getDate())}`;
  return t.getFullYear() !== now.getFullYear() ? `${date} ${String(t.getFullYear())} ${clock}` : `${date} ${clock}`;
}

/** time.Time.Format(time.RFC3339) of a local time, as the store's errors print one. */
export function rfc3339(t: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const off = -t.getTimezoneOffset();
  const zone = off === 0 ? "Z" : `${off > 0 ? "+" : "-"}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
  return `${String(t.getFullYear())}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}${zone}`;
}

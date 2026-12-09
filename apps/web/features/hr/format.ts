// Times come from the API in UTC and are shown in the viewer's local time zone.

const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });
const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const stamp = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** "Fri, Nov 6" */
export const formatDay = (iso: string) => day.format(new Date(iso));

/** "7:12 AM" */
export const formatTime = (iso: string) => time.format(new Date(iso));

/** "Nov 6, 4:00 PM" */
export const formatStamp = (iso: string) => stamp.format(new Date(iso));

/** "7:00 AM – 3:00 PM", or "7:00 AM – no clock-out" */
export const formatSpan = (from: string, to?: string) => `${formatTime(from)} – ${to ? formatTime(to) : "no clock-out"}`;

/** "Nov 9 – Nov 22" for a pay period, whose end is exclusive. */
export const formatPeriod = (startsAt: string, endsAt: string) =>
  `${date.format(new Date(startsAt))} – ${date.format(new Date(new Date(endsAt).getTime() - 1))}`;

/** Hours between two instants, to one decimal. */
export const hoursBetween = (from: string, to: string) => Math.round(((new Date(to).getTime() - new Date(from).getTime()) / 36e5) * 10) / 10;

/** "38.5", always one decimal so columns line up. */
export const roundHours = (h: number) => h.toFixed(1);

/** "38.5 h" */
export const formatHours = (h: number) => `${roundHours(h)} h`;

/** "Wed, Dec 2" for one day, "Wed, Dec 2 – Fri, Dec 4" for more. The end is exclusive. */
export const formatDays = (startsAt: string, endsAt: string) => {
  const last = new Date(new Date(endsAt).getTime() - 1).toISOString();
  return formatDay(startsAt) === formatDay(last) ? formatDay(startsAt) : `${formatDay(startsAt)} – ${formatDay(last)}`;
};

/** Whole days covered, counting a part day as one. */
export const daysBetween = (startsAt: string, endsAt: string) =>
  Math.max(1, Math.round((new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 864e5));

/** "08:00" → "8:00 AM", "24:00" → "12:00 AM" (midnight at the end of the day). */
export const formatClock = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return time.format(new Date(2000, 0, 1, h % 24, m));
};

/** The availability entry for a date (weekday 1 = Monday … 7 = Sunday). */
export const isoWeekday = (d: Date) => ((d.getDay() + 6) % 7) + 1;

const money = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });

/** 163400 → "$1,634.00" */
export const formatMoney = (cents: number) => money.format(cents / 100);

/** "2026-11-27" (a calendar date, no time zone) → "Nov 27" */
export const formatDate = (ymd: string) => date.format(new Date(`${ymd}T12:00:00`));

// Regular advance times, such as Monday, Wednesday and Friday at 9 PM.
import type { LeagueRecord, Schedule } from "./types.ts";

const HOUR = 3_600_000;
/** After an advance, nobody should get less than this to play. */
const MIN_GAP_MS = 20 * HOUR;
/** How long a missed advance shows as due before moving to the next time. */
const LATE_MS = 12 * HOUR;

/** How far the zone's clocks are ahead of UTC at that moment. */
function offset(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(at / 1000) * 1000;
}

export function validSchedule(s: unknown): s is Schedule {
  const x = s as Schedule | null;
  if (!x || !Array.isArray(x.days) || !x.days.length || !x.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return false;
  if (typeof x.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(x.time) || typeof x.zone !== "string" || !x.zone) return false;
  try {
    offset(0, x.zone);
    return true;
  } catch {
    return false;
  }
}

/** The first scheduled time after `from`. */
export function nextTime({ days, time, zone }: Schedule, from: number): number {
  const today = new Date(from + offset(from, zone));
  const [h, min] = time.split(":").map(Number);
  for (let i = 0; ; i++) {
    const wall = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i, h, min);
    if (!days.includes(new Date(wall).getUTCDay())) continue;
    // Looked up twice, since the clocks may change in between.
    const at = wall - offset(wall - offset(wall, zone), zone);
    if (at > from) return at;
  }
}

const automatic = (rec: LeagueRecord, at: number): LeagueRecord => ({ ...rec, deadline: at, automatic: at });

/** The deadline for a week that just started. */
export const forNewWeek = (rec: LeagueRecord, now: number): LeagueRecord =>
  rec.schedule ? automatic(rec, nextTime(rec.schedule, now + MIN_GAP_MS)) : { ...rec, deadline: null, automatic: null };

/** Puts the scheduled time back, or moves on from one that was missed. */
export const backToSchedule = (rec: LeagueRecord, now: number): LeagueRecord =>
  rec.schedule ? automatic(rec, rec.automatic && rec.automatic > now ? rec.automatic : nextTime(rec.schedule, now)) : rec;

export const movePastMissed = (rec: LeagueRecord, now: number): LeagueRecord =>
  rec.schedule && rec.deadline && now - rec.deadline > LATE_MS ? automatic(rec, nextTime(rec.schedule, now)) : rec;

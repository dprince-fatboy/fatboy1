// Who's holding us up: notes when each user finishes, and counts who was last. No I/O.
import type { Member, Snapshot } from "./types.ts";

interface OpenWeek {
  id: string;
  label: string;
  /** Users with a game to play, not counting anyone on autopilot. */
  playing: string[];
  /** When the game first reported each user finished. */
  done: Record<string, number>;
  /** The latest update that covered this week. */
  seenAt: number;
}

export interface WaitLog {
  /** The first week counted. */
  since: string;
  weeks: { label: string; playing: string[]; last: string[] }[];
  open: OpenWeek;
}

export interface WaitInfo {
  since: string;
  /** Most often last first. */
  rows: { id: string; name: string; last: number; of: number }[];
  /** The newest week with an answer, such as "Week 11: Mike and Dave". */
  latest: string | null;
}

/** With a gap this many updates long, we can't tell who finished in time. */
const LONG_GAP = 3;

const finished = (s: Snapshot, m: Member) =>
  m.ready || !!m.result || s.week.games.some((g) => g.played && (g.home.memberId === m.id || g.away.memberId === m.id));

/** Whoever finished last or not at all; nobody when everyone finished in the same update. */
function lastOf(w: OpenWeek): string[] {
  const at = (id: string) => w.done[id] ?? Infinity;
  const latest = Math.max(...w.playing.map(at));
  const last = w.playing.filter((id) => at(id) === latest);
  return last.length === w.playing.length ? [] : last;
}

const close = (w: OpenWeek) => ({ label: w.label, playing: w.playing, last: lastOf(w) });

/** Takes in one update from the game. */
export function noteWaits(log: WaitLog | undefined, s: Snapshot): WaitLog | undefined {
  if (s.syncFailed || (log && s.syncedAt < log.open.seenAt)) return log;
  const same = log?.open.id === s.week.id;
  const done = same ? { ...log.open.done } : {};
  const has = (m: Member) => s.week.games.some((g) => g.home.memberId === m.id || g.away.memberId === m.id);
  const users = s.members.filter((m) => !m.tracker && !m.autopilot && has(m));
  for (const m of users) if (finished(s, m)) done[m.id] ??= s.syncedAt;
  const open: OpenWeek = { id: s.week.id, label: s.week.label, playing: users.map((m) => m.id), done, seenAt: s.syncedAt };
  if (!log) return { since: s.week.label, weeks: [], open };
  if (same) return { ...log, open };

  const old = log.open;
  const everyone = old.playing.every((id) => id in old.done);
  const sure = everyone || s.syncedAt - old.seenAt <= LONG_GAP * s.syncEveryMs;
  return { ...log, weeks: old.playing.length && sure ? [...log.weeks, close(old)] : log.weeks, open };
}

export function buildWaits(members: Member[], log: WaitLog | undefined): WaitInfo | null {
  if (!log) return null;
  // This week counts as soon as everyone has finished.
  const { open } = log;
  const weeks = open.playing.length && open.playing.every((id) => id in open.done) ? [...log.weeks, close(open)] : log.weeks;
  const nameOf = new Map(members.map((m) => [m.id, m.name]));
  const newest = weeks.at(-1);
  const names = newest?.last.flatMap((id) => nameOf.get(id) ?? []) ?? [];
  return {
    since: log.since,
    rows: members.map((m) => ({
      id: m.id, name: m.name, last: weeks.filter((w) => w.last.includes(m.id)).length, of: weeks.filter((w) => w.playing.includes(m.id)).length,
    })).filter((r) => r.of).sort((x, y) => y.last - x.last || x.of - y.of || x.name.localeCompare(y.name)),
    latest: newest ? `${newest.label}: ${names.length ? names.join(" and ") : "nobody, everyone finished together"}` : null,
  };
}

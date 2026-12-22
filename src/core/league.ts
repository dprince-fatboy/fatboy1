// Every rule about who counts as played, ready or waiting. No I/O here, so the
// server, the in-browser preview and the tests all run exactly the same code.
import { backToSchedule, forNewWeek, movePastMissed, validSchedule } from "./schedule.ts";
import type { Action, Game, LeagueRecord, Member, Role, Row, Side, Snapshot, View, Week } from "./types.ts";

/** An action that can't be done; the message is shown to the person. */
export class ActionError extends Error {}

const YEAR_MS = 366 * 24 * 60 * 60_000;

export const newRecord = (snapshot: Snapshot): LeagueRecord => ({ snapshot, taps: [], deadline: null, advance: null });

/** The week on screen; null when it was started by hand and its schedule isn't known. */
const currentWeek = (rec: LeagueRecord): Week | null => (rec.advance ? rec.snapshot.nextWeek : rec.snapshot.week);

const weekKey = (rec: LeagueRecord) => rec.snapshot.week.id + (rec.advance ? "+" : "");

const sideOf = (game: Game, id: string): { mine: Side; other: Side; home: boolean } | null =>
  game.home.memberId === id ? { mine: game.home, other: game.away, home: true }
  : game.away.memberId === id ? { mine: game.away, other: game.home, home: false }
  : null;

const gameOf = (week: Week | null, id: string) => week?.games.find((g) => sideOf(g, id));

/** Everyone one tap covers: the user, plus their opponent in a user vs. user game. */
function coveredBy(rec: LeagueRecord, memberId: string): string[] {
  const game = gameOf(currentWeek(rec), memberId);
  const ids = game ? [game.home.memberId, game.away.memberId] : [memberId];
  return ids.filter((id): id is string => id !== null);
}

function tapFor(rec: LeagueRecord, memberId: string) {
  const ids = coveredBy(rec, memberId);
  // A sync newer than the tap wins, unless that sync is still on last week.
  return rec.taps.find((t) => ids.includes(t.memberId) && (rec.advance || t.at > rec.snapshot.syncedAt));
}

function rowFor(rec: LeagueRecord, m: Member, role: Role): Row {
  const week = currentWeek(rec);
  const game = gameOf(week, m.id);
  const side = game && sideOf(game, m.id);
  const played = !rec.advance && !!(game?.played || m.result);
  const tap = played ? undefined : tapFor(rec, m.id);

  let result: string | null = null;
  if (played && m.result) result = m.result;
  else if (played && side) {
    const [us, them] = [side.mine.score, side.other.score];
    result = `${us > them ? "W" : us < them ? "L" : "T"} ${us}-${them}`;
  }

  const status =
    m.autopilot ? "autopilot"
    : m.ready && !rec.advance ? "ready"
    : played || tap ? "played"
    : week && !week.gamesUnknown && !game ? "bye"
    : "not_played";

  return {
    id: m.id, name: m.name, team: m.team, status, result,
    box: (played && game?.played && game.box) || null,
    opponent: side ? `${side.home ? "vs" : "at"} ${side.other.team}` : null,
    markedBy: status === "played" && tap ? (rec.snapshot.members.find((x) => x.id === tap.byId)?.name ?? null) : null,
    sourceNote: role === "commissioner" ? (m.sourceNote ?? null) : null,
  };
}

export function buildView(rec: LeagueRecord, role: Role, now: number): View {
  const s = rec.snapshot;
  return {
    leagueName: s.leagueName,
    weekKey: weekKey(rec),
    weekLabel: currentWeek(rec)?.label ?? "New week",
    noGames: !!currentWeek(rec)?.noGames,
    nextWeekLabel: rec.advance ? null : (s.nextWeek?.label ?? null),
    startedByHand: !!rec.advance,
    deadline: rec.deadline,
    ...(role === "commissioner" && { schedule: rec.schedule ?? null, overridden: !!rec.schedule && rec.deadline !== rec.automatic }),
    syncedAt: s.syncedAt,
    freshness: s.syncFailed ? "failed" : now - s.syncedAt > 2 * s.syncEveryMs ? "stale" : "ok",
    role,
    rows: s.members.filter((m) => !m.tracker).map((m) => rowFor(rec, m, role)),
  };
}

export function act(rec: LeagueRecord, action: Action, role: Role, now: number): LeagueRecord {
  if (!action || typeof action !== "object") throw new ActionError("That request didn't make sense.");
  if (action.weekKey !== weekKey(rec)) throw new ActionError("The week has changed. Check the list and try again.");

  switch (action.type) {
    case "mark": {
      const known = (id: string) => rec.snapshot.members.some((m) => m.id === id && !m.tracker);
      if (!known(action.memberId) || !known(action.byId)) throw new ActionError("That person isn't in this league.");
      const week = currentWeek(rec);
      if (week && !week.gamesUnknown && !gameOf(week, action.memberId)) throw new ActionError(week.noGames ? "There are no games right now." : "They have a bye this week.");
      const covered = coveredBy(rec, action.memberId);
      const taps = rec.taps.filter((t) => !covered.includes(t.memberId));
      return { ...rec, taps: [...taps, { memberId: action.memberId, byId: action.byId, at: now }] };
    }
    case "unmark": {
      const covered = coveredBy(rec, action.memberId);
      return { ...rec, taps: rec.taps.filter((t) => !covered.includes(t.memberId)) };
    }
    case "setDeadline": {
      requireCommissioner(role);
      const { at } = action;
      if (at !== null && !(Number.isFinite(at) && Math.abs(at - now) < YEAR_MS))
        throw new ActionError("Pick a deadline within the next year.");
      return { ...rec, deadline: at };
    }
    case "setSchedule": {
      requireCommissioner(role);
      const { schedule } = action;
      if (schedule === null) return { ...rec, schedule: null, automatic: null };
      if (!validSchedule(schedule)) throw new ActionError("Pick at least one day and a time.");
      const { days, time, zone } = schedule;
      return backToSchedule({ ...rec, schedule: { days, time, zone }, automatic: null }, now);
    }
    case "backToSchedule":
      requireCommissioner(role);
      return backToSchedule(rec, now);
    case "advance":
      requireCommissioner(role);
      if (rec.advance) throw new ActionError("The new week has already started.");
      return forNewWeek({
        ...rec, taps: [],
        advance: { fromWeekId: rec.snapshot.week.id, previous: { taps: rec.taps, deadline: rec.deadline, automatic: rec.automatic } },
      }, now);
    case "undoAdvance":
      requireCommissioner(role);
      return rec.advance ? { ...rec, ...rec.advance.previous, advance: null } : rec;
    default:
      throw new ActionError("That request didn't make sense.");
  }
}

function requireCommissioner(role: Role) {
  if (role !== "commissioner") throw new ActionError("Only the commissioner link can do that.");
}

/** Take in what the game just told us. */
export function ingest(rec: LeagueRecord, snapshot: Snapshot, now = snapshot.syncedAt): LeagueRecord {
  if (snapshot.syncedAt < rec.snapshot.syncedAt)
    // Older data adds nothing, except that updates have started failing.
    return snapshot.syncFailed ? { ...rec, snapshot: { ...rec.snapshot, syncFailed: true } } : rec;
  if (snapshot.week.id === rec.snapshot.week.id) return movePastMissed({ ...rec, snapshot }, now);
  // The game caught up with "We advanced": taps and deadline already belong to this week.
  if (rec.advance) return { ...rec, snapshot, advance: null };
  return forNewWeek({ ...newRecord(snapshot), schedule: rec.schedule }, now);
}

const list = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Group-chat text. The caller formats the deadline, since only it knows the time zone. */
export function reminderText(view: View, deadline: string | null): string {
  const names = (...s: Row["status"][]) => view.rows.filter((r) => s.includes(r.status)).map((r) => r.name);
  const toPlay = names("not_played");
  const toReady = names("played", "bye");
  if (!toPlay.length && !toReady.length) return `${view.weekLabel}: everyone is ready to advance.`;
  const parts = [
    toPlay.length && `still waiting on ${list(toPlay)} to play.`,
    toReady.length && `${list(toReady)} ${toReady.length > 1 ? "need" : "needs"} to ready up.`,
    deadline && `Advance is ${deadline}.`,
  ].filter(Boolean);
  return `${view.weekLabel}: ${parts.join(" ")}`;
}

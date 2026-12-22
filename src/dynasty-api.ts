// Reads the real league from Dynasty API and turns it into a Snapshot.
// Several fields are documented only as "string", so anything unrecognised is
// an error or a logged warning rather than a guess shown as fact.
import { DynastyClient, type Game as ApiGame, type League as ApiLeague, type Member as ApiMember, type Period } from "cfb27-dynasty";
import type { Game, Snapshot, Week } from "./core/types.ts";

export interface ApiData {
  league: ApiLeague;
  /** The week the member list is from. */
  period: Period;
  members: ApiMember[];
  games: ApiGame[];
}

export async function fetchLeague(client: DynastyClient): Promise<ApiData> {
  const [league, members, schedule] = await Promise.all([
    client.getLeague(), client.listMembers(), client.listSchedule({ user_games: true }),
  ]);
  return { league: league.data, period: members.period, members: members.data, games: schedule.data };
}

/** "2027 Wk 6" to "wk 6"; "Week 6" and "6" to "wk 6"; other names just lose the year. */
function weekName(text: string): string {
  const name = text.trim().toLowerCase().replace(/^20\d\d\s+/, "").replace(/\s+/g, " ");
  const n = name.match(/^(?:wk|week)?\.? ?(\d+)$/)?.[1];
  return n === undefined ? name : `wk ${Number(n)}`;
}

function isAutopilot(value: string): boolean {
  if (/^(|off|none|no|false|0|disabled|inactive|manual)$/i.test(value.trim())) return false;
  if (/^(on|yes|true|1|enabled|active)$|unlimited|week|advance|game/i.test(value)) return true;
  // Someone wrongly on this list would be dropped from "waiting on", so don't assume it.
  console.warn(`Unknown autopilot value: ${JSON.stringify(value)}`);
  return false;
}

export function toSnapshot(d: ApiData, opts: { trackerName: string; syncEveryMs: number }): Snapshot {
  const { league, period } = d;
  if (!league.last_sync_at || !league.current_period) throw new Error("Waiting for the first update from the game.");
  if (period.id < league.current_period.id) throw new Error("The member list is still from an older week.");

  const ids = new Set(d.members.map((m) => m.user_id));
  const side = (s: ApiGame["home"]) => ({ team: s.team, memberId: ids.has(s.user_id) ? String(s.user_id) : null, score: s.score });
  const gamesIn = (name: string): Game[] =>
    d.games.filter((g) => g.season === period.season && weekName(g.displayed_week) === name)
      .map((g) => ({ home: side(g.home), away: side(g.away), played: g.played }));

  const name = weekName(period.season_text);
  const n = name.match(/^wk (\d+)$/)?.[1];
  const games = gamesIn(name);
  // A numbered week always has games, and an opponent means someone has one.
  if (!games.length && (n !== undefined || d.members.some((m) => m.opponent.trim())))
    throw new Error(`Couldn't match ${JSON.stringify(period.season_text)} to any games on the schedule.`);

  const week: Week = {
    id: String(period.id),
    label: n === undefined ? period.season_text.replace(/^20\d\d\s+/, "") : `Week ${n}`,
    games,
    ...(!games.length && { noGames: true }),
  };
  // Kept word for word until we know how these fields read in a real league.
  const noteFor = (m: ApiMember) => {
    const g = d.games.find((x) => x.season === period.season && weekName(x.displayed_week) === name
      && (x.home.user_id === m.user_id || x.away.user_id === m.user_id));
    const schedule = g ? `played ${g.played ? "yes" : "no"}, score ${g.away.score}-${g.home.score}, result "${g.result}"` : "no game";
    return `Schedule: ${schedule}. Member list: result "${m.game_result}", opponent "${m.opponent}", autopilot "${m.auto_pilot}"`;
  };
  const following = n === undefined ? [] : gamesIn(`wk ${Number(n) + 1}`);
  const tracker = opts.trackerName.trim().toLowerCase();
  const syncFailed = league.status !== "active" || /fail|error/i.test(league.last_sync_status);

  return {
    leagueName: league.name,
    // After a failed sync, only the time the list was really read is honest.
    syncedAt: syncFailed
      ? Math.min(Date.parse(league.last_sync_at), ...d.members.map((m) => Date.parse(m.captured_at)))
      : Date.parse(league.last_sync_at),
    syncEveryMs: opts.syncEveryMs,
    syncFailed,
    members: d.members.map((m) => ({
      id: String(m.user_id), name: m.user_name, team: m.team_name, ready: m.ready_to_advance,
      autopilot: isAutopilot(m.auto_pilot), tracker: !!tracker && m.user_name.trim().toLowerCase() === tracker,
      sourceNote: noteFor(m),
    })),
    week,
    nextWeek: following.length ? { id: `${period.id}+1`, label: `Week ${Number(n) + 1}`, games: following } : null,
  };
}

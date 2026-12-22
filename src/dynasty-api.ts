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

/** "W 35-7" out of "W 35-7" or "W 35-7 vs 23 Miami"; null while the game is unplayed. */
function resultOf(m: ApiMember): string | null {
  const r = m.game_result.match(/^\s*([WLT])\w*[\s,:]*(\d+)\s*-\s*(\d+)/i);
  return r && `${r[1].toUpperCase()} ${r[2]}-${r[3]}`;
}

/** "miami" out of "Miami", "vs 23 Miami" or "W 35-7 vs 23 Miami". */
function opponentOf(m: ApiMember): string {
  return (m.opponent.trim() || m.game_result.trim()).toLowerCase()
    .replace(/^[wlt]\w*[\s,:]*\d+\s*-\s*\d+\s*/, "")
    .replace(/^(vs\.?|at|@)\s+/, "")
    .replace(/^#?\d+\s+/, "");
}

/**
 * Which week of the schedule the member list is about. Week labels in the two
 * don't line up in real leagues, so this goes by who everyone is playing.
 */
function findWeek(members: ApiMember[], season: ApiGame[], name: string): number | null {
  const listed = members.map((m) => [m.user_id, opponentOf(m)] as const).filter(([, opponent]) => opponent);
  const hits = new Map<number, number>();
  for (const g of season) {
    const agrees = (me: ApiGame["home"], them: ApiGame["home"]) =>
      listed.some(([id, opponent]) => id === me.user_id && opponent === them.team.trim().toLowerCase());
    hits.set(g.week, (hits.get(g.week) ?? 0) + Number(agrees(g.home, g.away)) + Number(agrees(g.away, g.home)));
  }
  const most = Math.max(0, ...hits.values());
  // One or two chance matches from another week aren't enough.
  if (!most || most < listed.length / 2) return null;
  const best = [...hits].filter(([, count]) => count === most).map(([week]) => week);
  if (best.length === 1) return best[0];
  return best.find((w) => season.some((g) => g.week === w && weekName(g.displayed_week) === name)) ?? null;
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
  const season = d.games.filter((g) => g.season === period.season);
  const gamesIn = (index: number): Game[] =>
    season.filter((g) => g.week === index).map((g) => ({ home: side(g.home), away: side(g.away), played: g.played }));

  const name = weekName(period.season_text);
  const n = name.match(/^wk (\d+)$/)?.[1];
  const index = findWeek(d.members, season, name);
  const anyOpponent = d.members.some((m) => opponentOf(m));

  const week: Week = {
    id: String(period.id),
    label: n === undefined ? period.season_text.replace(/^20\d\d\s+/, "") : `Week ${n}`,
    games: index === null ? [] : gamesIn(index),
    // A numbered week always has games, and an opponent means someone has one.
    ...(index === null && (n !== undefined || anyOpponent ? { gamesUnknown: true } : { noGames: true })),
  };
  if (week.gamesUnknown) console.warn(`Couldn't match ${JSON.stringify(period.season_text)} to a week on the schedule.`);

  // Word for word, so a wrong status can be traced to what the game sent.
  const noteFor = (m: ApiMember) => {
    const g = season.find((x) => x.week === index && (x.home.user_id === m.user_id || x.away.user_id === m.user_id));
    const schedule = g
      ? `week ${g.week} (shown as "${g.displayed_week}"), ${g.away.team} at ${g.home.team}, played ${g.played ? "yes" : "no"}, ${g.away.score}-${g.home.score}`
      : "no game matched";
    return `Member list for "${period.season_text}": result "${m.game_result}", opponent "${m.opponent}", autopilot "${m.auto_pilot}". Schedule: ${schedule}`;
  };
  const following = n === undefined || index === null ? [] : gamesIn(index + 1);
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
      result: resultOf(m), sourceNote: noteFor(m),
    })),
    week,
    nextWeek: following.length ? { id: `${period.id}+1`, label: `Week ${Number(n) + 1}`, games: following } : null,
  };
}

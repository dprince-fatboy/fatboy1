// Reads the real league from Dynasty API and turns it into a Snapshot.
// Several fields are documented only as "string", so anything unrecognised is
// an error or a logged warning rather than a guess shown as fact.
import {
  DynastyApiError, DynastyClient, NotFoundError, type Award, type Game as ApiGame, type HeismanRank, type HistoryEntry, type League as ApiLeague, type Member as ApiMember, type Period, type PlayerStat, type Recruit, type RecruitEvent, type RecruitingClass, type Standing as ApiStanding,
} from "cfb27-dynasty";
import { readBox, type BoxScore } from "./core/box.ts";
import type { HistoryData, HistoryItem } from "./core/history.ts";
import type { LeagueData, SeasonGame } from "./core/info.ts";
import { BOARDS, type Board, type PlayersData, type Winner } from "./core/players.ts";
import { topPlayers, type TopPlayer } from "./core/recap.ts";
import { schoolKey, type Commit, type NewsItem, type RecruitingData } from "./core/recruiting.ts";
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

/** How a week reads on the page: "Week 6", or the stage's own name. */
function weekLabel(text: string): string {
  const n = weekName(text).match(/^wk (\d+)$/)?.[1];
  return n === undefined ? text.trim().replace(/^20\d\d\s+/, "") : `Week ${n}`;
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

/** Dynasty API's shared accounts are named like "pc-sync-01". */
const isTracker = (m: ApiMember, configured: string) => {
  const name = m.user_name.trim().toLowerCase();
  return name === configured || /^pc-sync-\d+$/.test(name);
};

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
  const side = (s: ApiGame["home"]) => ({
    team: s.team, memberId: ids.has(s.user_id) ? String(s.user_id) : null, score: s.score,
    ...rankOf(s),
  });
  const season = d.games.filter((g) => g.season === period.season);
  const gamesIn = (index: number): Game[] =>
    season.filter((g) => g.week === index).map((g) => ({ home: side(g.home), away: side(g.away), played: g.played, ...boxId(g) }));

  const name = weekName(period.season_text);
  const n = name.match(/^wk (\d+)$/)?.[1];
  const index = findWeek(d.members, season, name);
  const anyOpponent = d.members.some((m) => opponentOf(m));

  const week: Week = {
    id: String(period.id),
    label: weekLabel(period.season_text),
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
  const before = index === null ? [] : gamesIn(index - 1);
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
      autopilot: isAutopilot(m.auto_pilot), tracker: isTracker(m, tracker),
      result: resultOf(m), sourceNote: noteFor(m),
    })),
    week,
    nextWeek: following.length ? { id: `${period.id}+1`, label: `Week ${Number(n) + 1}`, games: following } : null,
    lastWeek: before.length ? { id: `${period.id}-1`, label: n === undefined ? "" : `Week ${Number(n) - 1}`, games: before } : null,
  };
}

/** Trimmed for storage. Keeps every user's id, including people who have since left. */
const rankOf = (s: ApiGame["home"]) => (s.rank_at_game && s.rank_at_game <= 25 ? { rank: s.rank_at_game } : {});

export function toSeason(games: ApiGame[], season: number, label: (g: ApiGame) => string = (g) => g.displayed_week): SeasonGame[] {
  const side = (s: ApiGame["home"]) => ({ team: s.team, memberId: s.user_id < 0 ? null : String(s.user_id), score: s.score, ...rankOf(s) });
  return games.filter((g) => g.season === season)
    .map((g) => ({ week: g.week, label: label(g), home: side(g.home), away: side(g.away), played: g.played, ...boxId(g) }));
}

/** Names for this season's weeks. Schedule labels can be off by a week, so count from the week we're sure of. */
function weekLabels(d: ApiData): { index: number | null; label: (g: Pick<ApiGame, "week" | "displayed_week" | "bowl_name">) => string } {
  const name = weekName(d.period.season_text);
  const n = name.match(/^wk (\d+)$/)?.[1];
  const index = findWeek(d.members, d.games.filter((g) => g.season === d.period.season), name);
  const label = (g: Pick<ApiGame, "week" | "displayed_week" | "bowl_name">) => {
    if (g.bowl_name) return g.bowl_name;
    if (!/^(wk|week)?\.? ?\d+$/i.test(g.displayed_week.trim())) return g.displayed_week;
    return n !== undefined && index !== null ? `Week ${Number(n) + g.week - index}` : "";
  };
  return { index, label };
}

export function toLeagueData(d: ApiData, standings: ApiStanding[], past: LeagueData["seasons"], missing: number[] = []): LeagueData {
  const season = d.period.season;
  const { index, label } = weekLabels(d);
  const current = toSeason(d.games, season, label).map((g) => (g.week === index ? { ...g, current: true } : g));
  const teams = new Map(d.members.map((m) => [m.team_key, String(m.user_id)]));
  return {
    season,
    standings: standings.filter((s) => teams.has(s.team_key)).map((s) => ({
      memberId: teams.get(s.team_key)!, conference: s.conference, record: s.record, confRecord: s.conference_record,
      wins: s.wins, losses: s.losses, rank: s.rank,
    })),
    teams: standings.map((s) => {
      const [confWins = 0, confLosses = 0] = s.conference_record.split("-").map((x) => Number(x) || 0);
      return {
        team: s.name, memberId: teams.get(s.team_key) ?? null, conference: s.conference, rank: s.rank >= 1 && s.rank <= 25 ? s.rank : 0,
        wins: s.wins, losses: s.losses, confWins, confLosses,
      };
    }),
    seasons: [{ season, games: current }, ...past],
    missing,
  };
}

/** null when Dynasty API hasn't collected it yet; it does weekly lists apart from scores. */
async function ifCollected<T>(name: string, call: Promise<T>): Promise<T | null> {
  try {
    return await call;
  } catch (e) {
    // "Not found or not synced yet", so it's a wait and not a failure.
    if (e instanceof NotFoundError) return null;
    throw new Error(`${name}: ${e instanceof DynastyApiError ? `${e.status} ${e.code}` : e instanceof Error ? e.name : "unknown"}`);
  }
}

export interface ApiRecruiting {
  classes: RecruitingClass[];
  recruits: Recruit[];
  events: RecruitEvent[];
  /** Lists Dynasty API hasn't collected yet; it does so weekly, apart from scores. */
  notYet: ("classes" | "recruits" | "news")[];
}

export async function fetchRecruiting(client: DynastyClient): Promise<ApiRecruiting> {
  // National lists, so they get longer to arrive than the week screen's calls.
  const slow = { timeoutMs: 20_000 };
  const notYet: ApiRecruiting["notYet"] = [];
  const list = async <T>(name: ApiRecruiting["notYet"][number], call: Promise<{ data: T[] | null }>): Promise<T[]> => {
    const found = await ifCollected(name, call);
    if (!found) notYet.push(name);
    return found?.data ?? [];
  };
  const [classes, recruits, events] = await Promise.all([
    list("classes", client.listRecruitingClasses({ type: "overall" }, slow)),
    list("recruits", client.listRecruits({ type: "overall", committed: true }, slow)),
    list("news", client.listRecruitCommits({ type: "overall" }, slow)),
  ]);
  return { classes, recruits, events, notYet };
}

/** Keeps only what involves the league's own schools; the national lists run to thousands. */
export function toRecruiting(d: ApiRecruiting, members: { id: string; team: string }[], teamKeys: Map<number, string>): RecruitingData {
  const teamOf = new Map(members.map((m) => [m.id, m.team]));
  // The class list may spell a school differently from the member list.
  const schools = new Map(members.map((m) => [schoolKey(m.team), m.id]));
  const mine = d.classes.flatMap((c) => {
    const memberId = teamKeys.get(c.team_key);
    if (!memberId || !teamOf.has(memberId)) return [];
    schools.set(schoolKey(c.name), memberId);
    return [{
      memberId, team: teamOf.get(memberId)!, rank: c.rank, conference: c.conference, confRank: c.conference_rank, points: c.points,
      total: c.commits.total, five: c.commits.five_star, four: c.commits.four_star, three: c.commits.three_star,
    }];
  });
  const plain = (school: string) => teamOf.get(schools.get(schoolKey(school)) ?? "") ?? school;

  const commits: Record<string, Commit[]> = {};
  for (const r of d.recruits) {
    const id = r.school && schools.get(schoolKey(r.school.name));
    if (!id) continue;
    (commits[id] ??= []).push({
      name: r.name, position: r.position, stars: r.stars, rank: r.national_rank, signed: r.signed,
      transferFrom: r.transfer ? (r.transfer_from?.name ?? "another school") : null, devTrait: r.dev_trait,
    });
  }
  for (const list of Object.values(commits))
    list.sort((x, y) => y.stars - x.stars || (x.rank || 9999) - (y.rank || 9999));

  const news = d.events.flatMap((e): NewsItem[] => {
    const to = e.school ? plain(e.school.name) : null;
    const from = e.previous_school ? plain(e.previous_school) : null;
    const kind = e.kind === "commit" && from ? "flip" : e.kind;
    const known = (kind === "decommit" && from) || ((kind === "commit" || kind === "sign" || kind === "flip") && to);
    // A signing's previous school, if any, was already reported as a flip.
    const left = kind === "sign" ? null : from;
    if (!known || ![to, left].some((s) => s && schools.has(schoolKey(s)))) return [];
    return [{
      when: weekLabel(e.season_text), kind: kind as NewsItem["kind"], to, from: left,
      name: e.name, position: e.position, stars: e.stars, rank: e.national_rank, transfer: e.transfer,
    }];
  });
  return { classes: mine, commits, news: news.slice(0, 200), waiting: d.notYet.includes("classes") };
}

export interface ApiPlayers {
  heisman: { period: Period; data: HeismanRank[] | null } | null;
  stats: { period: Period; data: PlayerStat[] | null } | null;
  awards: { season: number; data: Award[] | null } | null;
}

export async function fetchPlayers(client: DynastyClient): Promise<ApiPlayers> {
  const slow = { timeoutMs: 20_000 };
  const [heisman, stats, awards] = await Promise.all([
    ifCollected("heisman", client.listHeismanWatch({}, slow)),
    ifCollected("player stats", client.listPlayerStats({}, slow)),
    ifCollected("awards", client.listAwards({}, slow)),
  ]);
  return { heisman, stats, awards };
}

// Dynasty API documents only "passYards" and "defenseSacks", so accept the usual
// spellings of the rest. Exact matches only: a near miss could be another stat.
const spell = (heads: string[], tails: string[]) => heads.flatMap((h) => tails.map((t) => h + t));
const YARDS = ["yards", "yds"], TDS = ["touchdowns", "touchdown", "tds", "td"];
const DEFENSE = ["defense", "defensive", "def"];
const SPELLINGS: Record<Board, string[]> = {
  "Passing yards": spell(["pass", "passing"], YARDS),
  "Passing touchdowns": spell(["pass", "passing"], TDS),
  "Rushing yards": spell(["rush", "rushing"], YARDS),
  "Rushing touchdowns": spell(["rush", "rushing"], TDS),
  "Receiving yards": spell(["receiving", "receive", "rec", "reception", "receptions"], YARDS),
  "Receiving touchdowns": spell(["receiving", "receive", "rec", "reception", "receptions"], TDS),
  Tackles: [...spell(DEFENSE, ["totaltackles", "tacklestotal", "tackles"]), "totaltackles", "tackles"],
  Sacks: [...spell(DEFENSE, ["sacks"]), "sacks"],
  // A bare "interceptions" could be the ones a quarterback threw.
  Interceptions: spell(DEFENSE, ["interceptions", "interception", "ints", "int"]),
};
const LEADERS_KEPT = 25;

/** `league` supplies the names of the weeks. */
export function toPlayers(d: ApiPlayers, teamKeys: Map<number, string>, league?: ApiData): PlayersData {
  const weekly = d.awards && { season: d.awards.season, winners: toWinners(d.awards, teamKeys, league) };
  const asOf = (p: Period) => `${p.season}, ${weekLabel(p.season_text)}`;
  const heisman = d.heisman && {
    asOf: asOf(d.heisman.period),
    players: (d.heisman.data ?? []).map((h) => ({
      rank: h.rank, name: h.name, position: h.position, year: h.class_year, team: h.team_name, memberId: teamKeys.get(h.team_key) ?? null,
      game: h.last_game, line: h.stat_line, isNew: h.new, moved: h.movement,
    })),
  };
  if (!d.stats) return { weekly, heisman, leaders: null };

  const players = d.stats.data ?? [];
  // Players may carry only the stats they have, so gather names from everyone.
  const sent = [...new Set(players.flatMap((p) => Object.keys(p.stats ?? {})))].sort();
  const bySpelling = new Map(sent.map((name) => [name.toLowerCase().replace(/[^a-z]/g, ""), name]));
  const missing: Board[] = [];
  const boards = BOARDS.flatMap((board) => {
    const stat = SPELLINGS[board].map((x) => bySpelling.get(x)).find((x) => x !== undefined);
    if (stat === undefined) { missing.push(board); return []; }
    return [{
      board,
      players: players
        .filter((p) => teamKeys.has(p.team_key) && p.stats[stat] > 0)
        .sort((x, y) => y.stats[stat] - x.stats[stat])
        .slice(0, LEADERS_KEPT)
        .map((p) => ({ name: p.name, position: p.position, memberId: teamKeys.get(p.team_key)!, value: p.stats[stat] })),
    }];
  });
  // Before anyone has played there are no stats to recognise, which isn't a problem.
  return { weekly, heisman, leaders: { asOf: asOf(d.stats.period), boards, unmatched: missing.length && sent.length ? { boards: missing, sent } : null } };
}

/** Names a box score in links and storage: the season and the game's key. */
const boxId = (g: ApiGame) => (g.has_box_score ? { box: `${g.season}-${g.key}` } : {});

/** null when Dynasty API doesn't have this box score (yet). */
export async function fetchBox(client: DynastyClient, id: string, members: { id: string; name: string }[]): Promise<BoxScore | null> {
  const [season, key] = id.split("-").map(Number);
  const game = (await ifCollected("box score", client.getGame(key, { season })))?.data;
  if (!game?.box_score) return null;
  const user = (userId: number) => members.find((m) => m.id === String(userId))?.name ?? null;
  return readBox(game.box_score, { away: user(game.away.user_id), home: user(game.home.user_id) });
}

/** null until Dynasty API has collected it. */
export async function fetchHistory(client: DynastyClient): Promise<HistoryData | null> {
  const found = await ifCollected("history", client.listLeagueHistory({}, { timeoutMs: 20_000 }));
  return found && toHistory(found.data ?? []);
}

const HISTORY_KINDS: Record<string, HistoryItem["kind"]> = {
  national_championship: "national", conference_championship: "conference", award: "award",
};

export function toHistory(entries: HistoryEntry[]): HistoryData {
  // The game lists real college football history before the dynasty's first
  // season; those rows never carry records, users or opponents.
  const ours = entries.filter((e) => e.team.record || e.team.user || e.opponent).map((e) => e.season);
  const first = Math.min(...ours);
  const team = (t: HistoryEntry["team"]) => ({ name: t.name, user: t.user || null });
  const items = entries.filter((e) => e.season >= first && HISTORY_KINDS[e.kind]).map((e): HistoryItem => {
    const kind = HISTORY_KINDS[e.kind];
    return {
      kind, season: e.season, title: kind === "conference" ? e.conference || e.title : e.title, team: team(e.team),
      winner: kind === "award" ? [e.name, e.position].filter(Boolean).join(", ") || null : null,
      opponent: e.opponent ? team(e.opponent) : null, score: kind === "award" ? null : (e.result || null),
    };
  });
  return items.length || !entries.length ? { items } : { items, onlyOlder: new Set(entries.map((e) => e.season)).size };
}

function toWinners({ season, data }: NonNullable<ApiPlayers["awards"]>, teamKeys: Map<number, string>, league?: ApiData): Winner[] {
  // Awards number their weeks the way the schedule does, so its names fit.
  const names = league && league.period.season === season ? weekLabels(league).label : () => "";
  const weekGames = new Map((league?.games ?? []).filter((g) => g.season === season).map((g) => [g.week, g]));
  const label = (week: number) => {
    const g = weekGames.get(week);
    // Bowls share a week, so one bowl's name doesn't fit them all.
    return g && !g.bowl_name ? names(g) : "";
  };
  return (data ?? []).filter((a) => a.name).map((a) => ({
    week: a.week, label: label(a.week), award: a.award, conference: a.conference, name: a.name, position: a.position,
    team: a.team_name, memberId: teamKeys.get(a.team_key) ?? null, game: a.game, line: a.stat_line,
  }));
}

/** The week's best players on users' teams. Games whose box score can't be read are skipped. */
export async function fetchTopPlayers(client: DynastyClient, ids: string[]): Promise<TopPlayer[]> {
  const found = await Promise.allSettled(ids.map((id) => {
    const [season, key] = id.split("-").map(Number);
    return client.getGame(key, { season }, { timeoutMs: 20_000 });
  }));
  return topPlayers(found.flatMap((r) => {
    if (r.status === "rejected") return [];
    const { home, away, box_score } = r.value.data;
    const users = new Map([home, away].filter((s) => s.user_id >= 0).map((s) => [s.team_key, String(s.user_id)]));
    return [{ raw: box_score, users }];
  }));
}

// The League tab: standings, next week, head-to-head and each user's season.
import { playoffPicture, type PlayoffInfo, type TeamRow } from "./playoff.ts";
import type { Recap } from "./recap.ts";
import { powerRankings, seasonStory, type PowerInfo, type StoryInfo } from "./power.ts";
import { buildWaits, type WaitInfo, type WaitLog } from "./waits.ts";
import { yearbookSeasons } from "./yearbook.ts";
import type { LeagueRecord, Member, Side } from "./types.ts";

export interface LeagueData {
  standings: { memberId: string; conference: string; record: string; confRecord: string; wins: number; losses: number; rank: number }[];
  /** Every school, for the playoff picture. */
  teams?: TeamRow[];
  /** The season being played. */
  season: number;
  /** Every game with a user in it, for each season we have. */
  seasons: { season: number; games: SeasonGame[] }[];
  /** Past seasons that couldn't be loaded, so head-to-head may be short. */
  missing?: number[];
}

export interface SeasonGame {
  /** Order within the season. */
  week: number;
  label: string;
  /** This is the week the league is on. */
  current?: boolean;
  home: Side;
  away: Side;
  played: boolean;
  /** Which box score to ask for, when there is one. */
  box?: string;
}

export interface Standing {
  id: string;
  name: string;
  team: string;
  record: string;
  confRecord: string;
  conference: string;
  /** null outside the Top 25. */
  rank: number | null;
}

export interface Rivalry {
  /** The user with more wins comes first. */
  a: string;
  b: string;
  aWins: number;
  bWins: number;
  /** Newest first, such as "2038: Mike 31, Dave 28". */
  games: string[];
}

export interface LeagueInfo {
  season: number;
  /** null when next week's schedule isn't known. */
  next: { label: string; games: { away: string; home: string; users: boolean }[]; byes: string[] } | null;
  standings: Standing[];
  /** "early" and "over" when there is nothing to project. */
  playoff: PlayoffInfo | "early" | "over";
  /** null until two weeks have finished. */
  story: StoryInfo | null;
  /** Seasons that have a yearbook, newest first. */
  yearbooks: number[];
  /** null until the first one is made. */
  recap: Recap | null;
  /** null until a week has finished. */
  power: PowerInfo | null;
  /** null until the first update has been noted. */
  waits: WaitInfo | null;
  rivalries: Rivalry[];
  /** The earliest season head-to-head covers. */
  since: number | null;
  /** Seasons head-to-head should cover but couldn't load. */
  missing: number[];
  /** This season's games by user id. */
  schedules: Record<string, { label: string; opponent: string; result: string | null; box: string | null }[]>;
}

export function buildInfo(rec: LeagueRecord, data: LeagueData, log?: WaitLog, recap: Recap | null = null): LeagueInfo {
  const members = rec.snapshot.members.filter((m) => !m.tracker);
  const byId = new Map(members.map((m) => [m.id, m]));
  const user = (s: Side) => (s.memberId === null ? undefined : byId.get(s.memberId));
  // After "We advanced", next week's games are this week's, and the following week isn't known.
  const upcoming = rec.advance ? null : rec.snapshot.nextWeek;

  return {
    season: data.season,
    next: upcoming && {
      label: upcoming.label,
      games: upcoming.games
        .filter((g) => user(g.home) || user(g.away))
        .map((g) => ({ away: sideName(g.away, user(g.away)), home: sideName(g.home, user(g.home)), users: !!user(g.home) && !!user(g.away) }))
        .sort((x, y) => Number(y.users) - Number(x.users)),
      byes: members.filter((m) => !upcoming.games.some((g) => g.home.memberId === m.id || g.away.memberId === m.id)).map((m) => m.name),
    },
    standings: data.standings
      .filter((s) => byId.has(s.memberId))
      .sort((x, y) => pct(y) - pct(x) || y.wins - x.wins || (x.rank || 999) - (y.rank || 999))
      .map((s) => ({
        id: s.memberId, name: byId.get(s.memberId)!.name, team: byId.get(s.memberId)!.team,
        record: s.record, confRecord: s.confRecord, conference: s.conference,
        rank: s.rank >= 1 && s.rank <= 25 ? s.rank : null,
      })),
    // Once the bowls start, the field is set and rankings no longer decide it.
    playoff: /^week \d+$|conf|^pre/i.test(rec.snapshot.week.label) ? (playoffPicture(members, data.teams ?? []) ?? "early") : "over",
    story: seasonStory(members, data),
    yearbooks: yearbookSeasons(data),
    recap,
    power: powerRankings(members, data),
    waits: buildWaits(members, log),
    rivalries: rivalries(data, user),
    since: data.seasons.length ? Math.min(...data.seasons.map((s) => s.season)) : null,
    missing: data.missing ?? [],
    schedules: Object.fromEntries(members.map((m) => [m.id, scheduleFor(m, data)])),
  };
}

const pct = (s: { wins: number; losses: number }) => (s.wins + s.losses ? s.wins / (s.wins + s.losses) : 0);
const sideName = (s: Side, m?: Member) => (m ? `${m.name} (${s.team})` : s.team);

function scheduleFor(m: Member, data: LeagueData) {
  const games = data.seasons.find((s) => s.season === data.season)?.games ?? [];
  return games
    .filter((g) => g.home.memberId === m.id || g.away.memberId === m.id)
    .sort((x, y) => x.week - y.week)
    .map((g) => {
      const home = g.home.memberId === m.id;
      const [us, them] = home ? [g.home, g.away] : [g.away, g.home];
      const score = `${us.score > them.score ? "W" : us.score < them.score ? "L" : "T"} ${us.score}-${them.score}`;
      return {
        label: g.label,
        opponent: `${home ? "vs" : "at"} ${them.team}`,
        // The member list can know this week's result before the schedule does.
        result: (g.current && m.result) || (g.played ? score : null),
        box: (g.played && g.box) || null,
      };
    });
}

function rivalries(data: LeagueData, user: (s: Side) => Member | undefined): Rivalry[] {
  const pairs = new Map<string, { x: Member; y: Member; xWins: number; yWins: number; games: { at: number; text: string }[] }>();
  for (const { season, games } of data.seasons)
    for (const g of games) {
      const [h, a] = [user(g.home), user(g.away)];
      if (!g.played || !h || !a) continue;
      const [x, y] = h.id < a.id ? [h, a] : [a, h];
      const key = `${x.id} ${y.id}`;
      const pair = pairs.get(key) ?? { x, y, xWins: 0, yWins: 0, games: [] };
      pairs.set(key, pair);
      const winner = g.home.score === g.away.score ? null : g.home.score > g.away.score ? h : a;
      if (winner === x) pair.xWins++;
      if (winner === y) pair.yWins++;
      const [w, l] = winner === a ? [a, h] : [h, a];
      const score = (m: Member) => (m === h ? g.home.score : g.away.score);
      pair.games.push({ at: season * 100 + g.week, text: `${season}: ${w.name} ${score(w)}, ${l.name} ${score(l)}` });
    }
  return [...pairs.values()]
    .map(({ x, y, xWins, yWins, games }) => {
      const lead = yWins > xWins ? { a: y.name, b: x.name, aWins: yWins, bWins: xWins } : { a: x.name, b: y.name, aWins: xWins, bWins: yWins };
      return { ...lead, games: games.sort((p, q) => q.at - p.at).map((p) => p.text) };
    })
    .sort((p, q) => q.games.length - p.games.length || p.a.localeCompare(q.a));
}

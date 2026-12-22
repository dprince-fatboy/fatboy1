// One season on one page: champions, rankings, best games and everyone's year.
import { buildHistory, type HistoryData, type HistoryInfo } from "./history.ts";
import type { LeagueData, SeasonGame } from "./info.ts";
import { awardTitle, buildPlayers, type PlayersData, type Winner } from "./players.ts";
import { finished, powerRankings, seasonStory, type PowerInfo, type StoryInfo } from "./power.ts";
import { recapLines, type Recap } from "./recap.ts";
import type { LeagueRecord, Member, Side } from "./types.ts";

/** What the game forgets once a season ends, saved along the way. */
export interface SeasonNotes {
  leaders?: PlayersData["leaders"];
  /** Players of the week, users' only. */
  winners?: Winner[];
  /** Each week's top passer, rusher and receiver, by one of that week's box scores. */
  tops?: { box: string; lines: string[] }[];
}

export interface YearbookInfo {
  season: number;
  /** "Final", or "Through Week 10". */
  status: string;
  over: boolean;
  /** null when champions and awards couldn't be loaded. */
  honors: HistoryInfo["seasons"][number] | null;
  power: PowerInfo | null;
  story: StoryInfo | null;
  /** Such as "Biggest upset". */
  records: { title: string; text: string }[];
  users: { id: string; name: string; team: string; record: string; about: string[]; games: { label: string; text: string }[] }[];
  /** Games between users, in order. */
  meetings: string[];
  leaders: { board: string; text: string }[];
  winners: string[];
  weeks: Recap[];
}

/** Seasons with something to show, newest first. */
export const yearbookSeasons = (data: LeagueData): number[] =>
  data.seasons.filter((s) => finished(data, s.season).length).map((s) => s.season).sort((x, y) => y - x);

export function buildYearbook(rec: LeagueRecord, data: LeagueData, history: HistoryData | null, notes: SeasonNotes, season: number): YearbookInfo | null {
  const games = finished(data, season).sort((x, y) => x.week - y.week);
  if (!games.length) return null;
  const over = season < data.season || !!history?.items.some((i) => i.season === season && i.kind === "national");

  // People change schools, so everyone gets the team they had that season.
  const teamThen = (id: string) => {
    const g = games.filter((x) => x.home.memberId === id || x.away.memberId === id).at(-1);
    return g && (g.home.memberId === id ? g.home.team : g.away.team);
  };
  const members = rec.snapshot.members.flatMap((m): Member[] => {
    const team = !m.tracker && teamThen(m.id);
    return team ? [{ ...m, team }] : [];
  });
  const then: LeagueRecord = { ...rec, snapshot: { ...rec.snapshot, members } };
  const that = { ...data, season };
  const user = (s: Side) => members.find((m) => m.id === s.memberId);
  const label = (s: Side) => {
    const m = user(s), rank = s.rank ? `#${s.rank} ` : "";
    return m ? `${m.name} (${rank}${s.team})` : `${rank}${s.team}`;
  };
  const power = powerRankings(members, that);

  const weekNos = [...new Set(games.map((g) => g.week))];
  const weeks = weekNos.map((week) => {
    const these = games.filter((g) => g.week === week);
    const top = notes.tops?.find((t) => these.some((g) => g.box === t.box))?.lines ?? [];
    return { label: weekName(these), lines: [...recapLines(then, these, []), ...top] };
  }).filter((w) => w.lines.length);

  const through = weekName(games.filter((g) => g.week === weekNos.at(-1)));

  const own = (m: Member) => games.filter((g) => g.home.memberId === m.id || g.away.memberId === m.id)
    .map((g) => (g.home.memberId === m.id ? { g, us: g.home, them: g.away, at: "vs" } : { g, us: g.away, them: g.home, at: "at" }));
  type Played = ReturnType<typeof own>[number];
  const margin = (p: Played) => p.us.score - p.them.score;
  const most = <T>(list: T[], score: (x: T) => number) => list.reduce<T | null>((x, y) => (x === null || score(y) > score(x) ? y : x), null);
  const one = (n: number) => n.toFixed(1).replace(/\.0$/, "");

  const users = members.map((m) => {
    const all = own(m), wins = all.filter((p) => margin(p) > 0), losses = all.filter((p) => margin(p) < 0), ties = all.length - wins.length - losses.length;
    const per = (pick: (p: Played) => number) => all.reduce((n, p) => n + pick(p), 0) / all.length;
    let run = 0, streak = 0;
    for (const p of all) streak = Math.max(streak, (run = margin(p) > 0 ? run + 1 : 0));
    return { m, all, wins, losses, streak, scored: per((p) => p.us.score), allowed: per((p) => p.them.score), record: [wins.length, losses.length, ...(ties ? [ties] : [])].join("-") };
  });
  const order = power?.rows.map((r) => r.id) ?? [];
  users.sort((x, y) => order.indexOf(x.m.id) - order.indexOf(y.m.id));

  const involved = games.filter((g) => user(g.home) || user(g.away)).map((g) => {
    const [won, lost] = g.home.score >= g.away.score ? [g.home, g.away] : [g.away, g.home];
    return { g, won, lost, by: won.score - lost.score };
  });
  const decided = involved.filter((r) => r.by > 0);
  const when = (g: SeasonGame) => (weekName([g]) ? `, ${weekName([g])}` : "");
  const beat = (r: (typeof involved)[number]) => `${label(r.won)} beat ${label(r.lost)} ${r.won.score}-${r.lost.score}${when(r.g)}`;
  const place = (s: Side) => s.rank || 40;
  const records: YearbookInfo["records"] = [];
  const add = <T>(title: string, best: T | null, text: (x: T) => string) => { if (best !== null) records.push({ title, text: text(best) }); };
  add("Biggest upset", most(decided.filter((r) => r.lost.rank && place(r.won) - place(r.lost) >= 5), (r) => place(r.won) - place(r.lost)), beat);
  add("Biggest win", most(decided.filter((r) => user(r.won)), (r) => r.by), beat);
  add("Toughest loss", most(decided.filter((r) => user(r.lost)), (r) => r.by), (r) => `${label(r.lost)} lost to ${label(r.won)} ${r.won.score}-${r.lost.score}${when(r.g)}`);
  add("Closest game", most(decided, (r) => -r.by * 1000 + r.won.score), beat);
  add("Highest scoring game", most(involved, (r) => r.won.score + r.lost.score), (r) => (r.by ? beat(r) : `${label(r.won)} tied ${label(r.lost)} ${r.won.score}-${r.lost.score}${when(r.g)}`));
  add("Longest win streak", most(users.filter((u) => u.streak > 1), (u) => u.streak), (u) => `${users.filter((x) => x.streak === u.streak).map((x) => x.m.name).join(" and ")}, ${u.streak} in a row`);
  add("Best offense", most(users, (u) => u.scored), (u) => `${u.m.name} (${u.m.team}), ${one(u.scored)} points a game`);
  add("Best defense", most(users, (u) => -u.allowed), (u) => `${u.m.name} (${u.m.team}), ${one(u.allowed)} points allowed a game`);

  const honors = history && buildHistory(then, history, "player").seasons.find((s) => s.season === season);
  const boards = notes.leaders ? buildPlayers(then, { weekly: null, heisman: null, leaders: notes.leaders }, "player").leaders!.boards : [];

  return {
    season, over, status: over ? "Final" : (through ? `Through ${through}` : "So far"),
    honors: history && (honors ?? { season, champion: null, national: [], conference: [], awards: [] }),
    power, story: seasonStory(members, that), records,
    users: users.map(({ m, all, wins, losses, scored, allowed, record }) => {
      const score = (p: Played) => `${p.us.score}-${p.them.score}`;
      const best = most(wins, (p) => 100 * (40 - place(p.them)) + margin(p)), worst = most(losses, (p) => -margin(p));
      return {
        id: m.id, name: m.name, team: m.team, record,
        about: [
          `Scored ${one(scored)} a game, allowed ${one(allowed)}`,
          ...(best ? [`Best win: ${label(best.them)} ${score(best)}`] : []),
          ...(worst ? [`Worst loss: ${label(worst.them)} ${score(worst)}`] : []),
        ],
        games: all.map((p) => ({ label: weekName([p.g]), text: `${margin(p) > 0 ? "W" : margin(p) < 0 ? "L" : "T"} ${score(p)} ${p.at} ${label(p.them)}` })),
      };
    }),
    meetings: involved.filter((r) => user(r.won) && user(r.lost)).map((r) => (r.by ? beat(r) : `${label(r.won)} tied ${label(r.lost)} ${r.won.score}-${r.lost.score}${when(r.g)}`)),
    leaders: boards.map((b) => ({ board: b.board, text: `${b.players[0].name}, ${b.players[0].about}. ${b.players[0].value}` })),
    winners: (notes.winners ?? []).filter((w) => user({ team: w.team, memberId: w.memberId, score: 0 })).sort((x, y) => x.week - y.week)
      .map((w) => `${w.label ? `${w.label}: ` : ""}${w.name}, ${[w.position, label({ team: w.team, memberId: w.memberId, score: 0 })].filter(Boolean).join(", ")}. ${awardTitle(w)}`),
    weeks,
  };
}

/** "Week 6" however the schedule wrote it. Bowls share a week, so one bowl's name doesn't fit them all. */
function weekName(games: SeasonGame[]): string {
  const names = new Set(games.map((g) => g.label.trim().replace(/^(?:wk|week)?\.? ?(\d+)$/i, "Week $1")));
  return names.size === 1 ? [...names][0] : "Bowls";
}

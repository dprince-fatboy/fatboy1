// A made-up league, so the page can be tried before connecting a real one.
import type { Game, LeagueRecord, Member, Snapshot, Week } from "./types.ts";

import type { LeagueData, SeasonGame } from "./info.ts";

const MIN = 60_000;

const people: [name: string, team: string][] = [
  ["Mike", "Texas"], ["Dave", "Ohio State"], ["Tyler", "Miami"], ["Chris", "Oregon"],
  ["Sam", "Utah"], ["Marcus", "LSU"], ["Jordan", "Penn State"], ["Andre", "Tennessee"],
];
const cpu = ["Iowa", "Baylor", "Clemson", "Washington", "Kansas State", "Auburn", "Wisconsin", "Florida", "Arizona", "Duke"];

const id = (i: number) => `u${i + 1}`;
const members: Member[] = [
  ...people.map(([name, team], i) => ({ id: id(i), name, team, ready: false, autopilot: name === "Andre", tracker: false })),
  { id: "tracker", name: "Tracking account", team: "Kent State", ready: true, autopilot: true, tracker: true },
];

/** Each week has one user vs. user game, one bye, and computer opponents for everyone else. */
function schedule(n: number): Week {
  const order = people.map((_, i) => (i + n) % people.length);
  // The third person in line has the bye.
  const [a, b, , ...rest] = order;
  const user = (i: number) => ({ team: people[i][1], memberId: id(i), score: 0 });
  const games: Game[] = [{ away: user(a), home: user(b), played: false }];
  rest.forEach((i, k) => {
    const them = { team: cpu[(n * 3 + k) % cpu.length], memberId: null, score: 0 };
    games.push(k % 2 ? { away: user(i), home: them, played: false } : { away: them, home: user(i), played: false });
  });
  return { id: String(n), label: `Week ${n}`, games };
}

// Home scores are even and away scores odd, so nobody ties.
const play = (g: Game, seed: number): Game => ({
  ...g, played: true,
  home: { ...g.home, score: 14 + 2 * ((seed * 5) % 16) },
  away: { ...g.away, score: 7 + 2 * ((seed * 7) % 17) },
});

/** Mid-week: a few games played, one of them by someone who forgot to ready up. */
export function demoSnapshot(now: number): Snapshot {
  const week = schedule(6);
  week.games = week.games.map((g, i) => (i === 1 || i === 2 || i === 3 ? play(g, i + 2) : g));
  const played = (m: Member) => week.games.some((g) => g.played && (g.home.memberId === m.id || g.away.memberId === m.id));
  let forgot = false;
  return {
    leagueName: "Saturday League (sample)",
    syncedAt: now - 12 * MIN,
    syncEveryMs: 30 * MIN,
    syncFailed: false,
    members: members.map((m) => {
      if (m.tracker || !played(m)) return m;
      if (!forgot) { forgot = true; return m; }
      return { ...m, ready: true };
    }),
    week,
    nextWeek: schedule(7),
  };
}

/** What the game would report next: one more result, or the new week once everyone is ready. */
export function nextDemoSnapshot(rec: LeagueRecord, now: number): Snapshot {
  const s = rec.snapshot;
  const base = { ...s, syncedAt: now, syncFailed: false };
  const waiting = s.members.some((m) => !m.ready && !m.autopilot && !m.tracker);
  if (rec.advance || !waiting) {
    const n = Number(s.week.id) + 1;
    return { ...base, week: schedule(n), nextWeek: schedule(n + 1), members: s.members.map((m) => ({ ...m, ready: m.tracker })) };
  }
  // Whoever had already played readies up; then one more game is played.
  const isAuto = (g: Game) => [g.home, g.away].some((x) => x.memberId && s.members.find((m) => m.id === x.memberId)?.autopilot);
  const next = s.week.games.find((g) => !g.played && !isAuto(g)) ?? s.week.games.find((g) => !g.played);
  const inGame = (m: Member, g: Game) => g.home.memberId === m.id || g.away.memberId === m.id;
  return {
    ...base,
    week: { ...s.week, games: s.week.games.map((g, i) => (g === next ? play(g, Number(s.week.id) + i) : g)) },
    members: s.members.map((m) => {
      const game = s.week.games.find((g) => inGame(m, g));
      return !game || game.played ? { ...m, ready: true } : m;
    }),
  };
}

/** Standings and past seasons that agree with whatever week the made-up league is on. */
export function demoLeagueData(rec: LeagueRecord): LeagueData {
  const now = Number(rec.snapshot.week.id);
  const weekOf = (n: number, season: number): SeasonGame[] =>
    (season === 2027 && n === now ? rec.snapshot.week.games
      : schedule(n).games.map((g, i) => (season < 2027 || n < now ? play(g, n * (season - 2020) + i) : g)))
      .map((g) => ({ ...g, week: n, label: `Week ${n}`, ...(season === 2027 && n === now && { current: true }) }));
  const seasonOf = (season: number) => ({ season, games: Array.from({ length: Math.max(12, now) }, (_, i) => weekOf(i + 1, season)).flat() });
  const seasons = [2027, 2026, 2025].map(seasonOf);
  const conferences = ["SEC", "Big Ten", "ACC", "Big Ten", "Big 12", "SEC", "Big Ten", "SEC"];
  return {
    season: 2027,
    seasons,
    standings: people.map((_, i) => {
      const mine = seasons[0].games.filter((g) => g.played && (g.home.memberId === id(i) || g.away.memberId === id(i)));
      const wins = mine.filter((g) => (g.home.memberId === id(i)) === g.home.score > g.away.score).length;
      const losses = mine.length - wins;
      const confWins = Math.floor(wins / 2), confLosses = Math.floor(losses / 2);
      return { memberId: id(i), conference: conferences[i], wins, losses, record: `${wins}-${losses}`, confRecord: `${confWins}-${confLosses}`, rank: losses > 2 ? 0 : 2 + losses * 6 + i };
    }),
  };
}

// A made-up league, so the page can be tried before connecting a real one.
import type { Game, LeagueRecord, Member, Side, Snapshot, Week } from "./types.ts";

import { readBox, type BoxScore, type RawBox } from "./box.ts";
import type { HistoryData, HistoryItem } from "./history.ts";
import type { LeagueData, SeasonGame } from "./info.ts";
import { BOARDS, type PlayersData } from "./players.ts";
import { recapLines, type Recap } from "./recap.ts";
import type { SeasonNotes } from "./yearbook.ts";
import type { WaitLog } from "./waits.ts";
import type { Commit, NewsItem, RecruitingData } from "./recruiting.ts";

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
  return { id: String(n), label: `Week ${n}`, games: games.map((g, i) => ({ ...g, box: `2027-${n * 10 + i}` })) };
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

const cpuRanks: Record<string, number> = { Clemson: 1 };
const ranked = (s: Game["home"]) => (cpuRanks[s.team] ? { ...s, rank: cpuRanks[s.team] } : s);

/** Who finished last in each week so far. */
export function demoWaits(rec: LeagueRecord): WaitLog {
  const now = Number(rec.snapshot.week.id);
  // The usual suspects.
  const slow = [5, 2, 0].map(id);
  const weeks = Array.from({ length: now - 1 }, (_, i) => {
    const playing = schedule(i + 1).games.flatMap((g) => [g.away.memberId, g.home.memberId]).filter((x) => x !== null);
    return { label: `Week ${i + 1}`, playing, last: slow.slice(i % 2).filter((x) => playing.includes(x)).slice(0, 1) };
  });
  return { since: "Week 1", weeks, open: { id: String(now), label: `Week ${now}`, playing: [], done: {}, seenAt: 0 } };
}

/** Standings and past seasons that agree with whatever week the made-up league is on. */
export function demoRecap(rec: LeagueRecord): Recap {
  const [a, b, c] = rec.snapshot.members.filter((m) => !m.tracker);
  const user = (m: Member, score: number, rank = 0): Side => ({ team: m.team, memberId: m.id, score, rank });
  const other = (team: string, score: number, rank = 0): Side => ({ team, memberId: null, score, rank });
  const lines = recapLines(rec, [
    { away: user(a, 31), home: other("Penn State", 28, 6), played: true },
    { away: other("Rice", 10), home: user(b, 52), played: true },
    { away: user(c, 13), home: other("LSU", 34), played: true },
  ], [{ stat: "Top passer", name: "D. Carter", memberId: b.id, line: "341 yards, 4 TD" }]);
  return { label: "Last week", lines };
}

export function demoLeagueData(rec: LeagueRecord): LeagueData {
  const now = Number(rec.snapshot.week.id);
  const weekOf = (n: number, season: number): SeasonGame[] =>
    (season === 2027 && n === now ? rec.snapshot.week.games
      : schedule(n).games.map((g, i) => (season < 2027 || n < now ? play(g, n * (season - 2020) + i) : g)))
      .map((g, i) => ({ ...g, home: ranked(g.home), away: ranked(g.away), box: `${season}-${n * 10 + i}`, week: n, label: `Week ${n}`, ...(season === 2027 && n === now && { current: true }) }));
  const seasonOf = (season: number) => ({ season, games: Array.from({ length: Math.max(12, now) }, (_, i) => weekOf(i + 1, season)).flat() });
  const seasons = [2027, 2026, 2025].map(seasonOf);
  const conferences = ["SEC", "Big Ten", "ACC", "Big Ten", "Big 12", "SEC", "Big Ten", "SEC"];
  const standings = people.map((_, i) => {
    const mine = seasons[0].games.filter((g) => g.played && (g.home.memberId === id(i) || g.away.memberId === id(i)));
    const wins = mine.filter((g) => (g.home.memberId === id(i)) === g.home.score > g.away.score).length;
    const losses = mine.length - wins;
    const confWins = Math.floor(wins / 2), confLosses = Math.floor(losses / 2);
    return { memberId: id(i), conference: conferences[i], wins, losses, record: `${wins}-${losses}`, confRecord: `${confWins}-${confLosses}`, rank: losses > 2 ? 0 : 2 + losses * 8 + i };
  });
  // Computer teams take whichever rankings the users don't have.
  const taken = new Set(standings.map((x) => x.rank));
  const free = Array.from({ length: 25 }, (_, i) => i + 1).filter((n) => !taken.has(n));
  const others = [
    "Clemson, ACC", "Georgia, SEC", "Notre Dame, Independent", "Alabama, SEC", "Michigan, Big Ten", "BYU, Big 12", "Boise State, Mountain West",
    "Oklahoma, SEC", "USC, Big Ten", "SMU, ACC", "Texas Tech, Big 12", "Tulane, American", "Ole Miss, SEC", "Indiana, Big Ten", "Louisville, ACC",
    "Arizona State, Big 12", "Missouri, SEC", "Illinois, Big Ten", "Memphis, American", "Iowa State, Big 12", "Virginia, ACC", "Nebraska, Big Ten",
    "Kansas, Big 12", "Auburn, SEC", "Army, American",
  ];
  const rows = others.map((x, i) => {
    const [team, conference] = x.split(", "), losses = Math.min(Math.floor((free[i] ?? 26) / 7), now - 1);
    return { team, conference, memberId: null, rank: free[i] ?? 0, wins: now - 1 - losses, losses, confWins: Math.max(0, 2 - losses), confLosses: Math.min(2, losses) };
  });
  const mine = standings.map((x) => {
    const [confWins, confLosses] = x.confRecord.split("-").map(Number);
    return { team: people[Number(x.memberId.slice(1)) - 1][1], conference: x.conference, memberId: x.memberId, rank: x.rank, wins: x.wins, losses: x.losses, confWins, confLosses };
  });
  return { season: 2027, seasons, standings, teams: [...mine, ...rows] };
}

/** Made-up recruits. The same ones every time, so the page doesn't jump around. */
export function demoRecruiting(): RecruitingData {
  const first = ["Jalen", "Cade", "Trey", "Malik", "Owen", "Deshawn", "Luke", "Isaiah", "Bryce", "Xavier", "Cole"];
  const last = ["Whitfield", "Barnes", "Okafor", "Hollis", "Merritt", "Dunn", "Pryor", "Castillo", "Vance", "Lott"];
  const positions = ["QB", "WR", "CB", "LT", "HB", "DT", "FS", "TE", "MIKE"];
  const commits: Record<string, Commit[]> = {};
  const classes = people.map(([, team], i) => {
    const list = Array.from({ length: 5 + ((i * 3) % 7) }, (_, k): Commit => {
      const n = i * 13 + k * 7;
      const stars = k === 0 && i % 3 === 0 ? 5 : k < 4 ? 4 : 3;
      return {
        name: `${first[n % first.length]} ${last[(n * 3 + i) % last.length]}`, position: positions[n % positions.length], stars,
        rank: (5 - stars) * 60 + k * 12 + i + 3, signed: false, transferFrom: null, devTrait: null,
      };
    });
    commits[id(i)] = list;
    const count = (s: number) => list.filter((c) => c.stars === s).length;
    return { memberId: id(i), team, conference: "", confRank: 0, points: 0, total: list.length, five: count(5), four: count(4), three: count(3), rank: 0 };
  });
  const value = (c: (typeof classes)[number]) => c.five * 5 + c.four * 3 + c.three;
  [...classes].sort((x, y) => value(y) - value(x)).forEach((c, k) => { c.rank = 2 + k * 5; });
  const pick = (i: number, k: number) => {
    const { name, position, stars, rank } = commits[id(i)][k];
    return { name, position, stars, rank, transfer: false };
  };
  const news: NewsItem[] = [
    { ...pick(0, 0), when: "Week 6", kind: "flip", to: "Texas", from: "Ohio State" },
    { ...pick(5, 1), when: "Week 6", kind: "commit", to: "LSU", from: null },
    { ...pick(3, 4), when: "Week 5", kind: "decommit", to: null, from: "Miami" },
    { ...pick(2, 2), when: "Week 5", kind: "commit", to: "Miami", from: null },
    { ...pick(6, 0), when: "Week 4", kind: "flip", to: "Penn State", from: "Wisconsin" },
  ];
  return { classes, commits, news };
}

export function demoNotes(season: number): SeasonNotes {
  const { leaders, weekly } = demoPlayers();
  return season === 2027 ? { leaders, winners: weekly!.winners } : {};
}

/** Made-up stars. One Heisman candidate plays for a school nobody in the league coaches. */
export function demoPlayers(): PlayersData {
  const first = ["Jamal", "Eli", "Tate", "Quincy", "Rashad", "Beau", "Marcel", "Drew"];
  const last = ["Harden", "Sloan", "Whitaker", "Gaines", "Boone", "Ellery", "Rhodes", "Kirby"];
  const boards: [positions: string[], top: number, step: number][] = [
    [["QB"], 1894, 143], [["QB"], 19, 2], [["HB"], 812, 71], [["HB"], 11, 1], [["WR", "WR", "TE"], 655, 48],
    [["WR", "WR", "TE"], 8, 1], [["MIKE", "SS", "WILL"], 58, 4], [["LEDG", "REDG", "DT"], 7.5, 0.5], [["CB", "FS"], 4, 0.4],
  ];
  const player = (n: number) => `${first[n % 8]} ${last[(n * 3 + (n >> 3)) % 8]}`;
  const winner = (week: number, award: string, conference: string, name: string, position: string, i: number | string, game: string, line: string) => ({
    week, label: `Week ${week}`, award, conference, name, position, game, line,
    team: typeof i === "number" ? people[i][1] : i, memberId: typeof i === "number" ? id(i) : null,
  });
  const off = "Offensive Player of the Week", def = "Defensive Player of the Week";
  return {
    weekly: {
      season: 2027,
      winners: [
        winner(5, off, "National", player(3), "QB", 1, "W 45-20 vs Duke", "27/33, 391 yards, 5 TD"),
        winner(5, def, "National", "Trey Vance", "CB", "Georgia", "W 24-10 at Auburn", "6 tackles, 2 INT, 1 TD"),
        winner(5, off, "SEC", player(5), "WR", 5, "W 35-20 vs Duke", "9 catches, 164 yards, 2 TD"),
        winner(5, def, "SEC", "Trey Vance", "CB", "Georgia", "W 24-10 at Auburn", "6 tackles, 2 INT, 1 TD"),
        winner(5, off, "ACC", "Malik Dunn", "HB", "Clemson", "W 31-28 vs Duke", "25 carries, 188 yards, 3 TD"),
        winner(4, off, "Big Ten", player(9), "HB", 6, "W 38-14 at Iowa", "21 carries, 176 yards, 3 TD"),
        winner(3, def, "Big 12", player(18), "LEDG", 4, "W 27-6 vs Baylor", "7 tackles, 3 sacks"),
      ],
    },
    heisman: {
      asOf: "2027, Week 6",
      players: [
        { rank: 1, name: player(3), position: "QB", year: "JR", team: "Ohio State", memberId: id(1), game: "W 31-17 vs Iowa", line: "24/31, 318 yards, 3 TD", isNew: false, moved: 1 },
        { rank: 2, name: "Colt Mabry", position: "HB", year: "SR", team: "Georgia", memberId: null, game: "W 28-10 vs Auburn", line: "22 carries, 141 yards, 2 TD", isNew: false, moved: -1 },
        { rank: 3, name: player(0), position: "QB", year: "SO", team: "Texas", memberId: id(0), game: "L 21-24 at Baylor", line: "19/33, 266 yards, 2 TD", isNew: false, moved: 0 },
        { rank: 4, name: player(5), position: "WR", year: "JR", team: "LSU", memberId: id(5), game: "W 35-20 vs Duke", line: "9 catches, 164 yards, 2 TD", isNew: true, moved: 0 },
      ],
    },
    leaders: {
      asOf: "2027, Week 6",
      unmatched: null,
      boards: boards.map(([positions, top, step], b) => {
        // Passing yards and touchdowns belong to the same players, and so on.
        const group = b < 6 ? b >> 1 : b;
        return {
        board: BOARDS[b],
        players: people.map((_, k) => ({
          name: player(group * 8 + ((k * 3 + 3 + group * 5) % 8)), position: positions[k % positions.length],
          memberId: id((k * 5 + 1 + group * 3) % people.length), value: b === 7 ? top - step * k : Math.round(top - step * k),
        })),
        };
      }),
    },
  };
}

/** A made-up box score that adds up to the game's final score. */
export function demoBox(rec: LeagueRecord, box: string): BoxScore | null {
  const g = demoLeagueData(rec).seasons.flatMap((s) => s.games).find((x) => x.box === box && x.played);
  if (!g) return null;
  const seed = Number(box.split("-")[1]);
  const names = ["J.Harden", "E.Sloan", "T.Whitaker", "Q.Gaines", "R.Boone", "B.Ellery", "M.Rhodes", "D.Kirby", "C.Mabry", "L.Pruitt"];
  const Positions = ["QB", "HB", "WR", "TE", "MIKE", "CB", "K"];
  const side = (s: Game["home"], k: number) => {
    // As many field goals as leave a whole number of touchdowns.
    const fg = Math.max(0, [0, 1, 2, 3, 4, 5, 6].findIndex((n) => s.score >= n * 3 && (s.score - n * 3) % 7 === 0));
    const td = Math.floor((s.score - fg * 3) / 7), passTD = Math.ceil(td / 2), rushTD = td - passTD;
    const pass = 180 + ((seed * 37 + k * 61) % 160), rush = 70 + ((seed * 23 + k * 47) % 130), att = 24 + ((seed + k * 3) % 12), done = att - 9;
    const first = Math.ceil(td / 3) * 7, second = Math.min(s.score - first, Math.floor(td / 3) * 7), third = Math.min(s.score - first - second, fg * 3);
    const seconds = 600 + (k ? 1 : -1) * ((seed * 17) % 140), picks = (seed + k) % 2;
    const raw: RawBox["Home"] = {
      Name: s.team, Score: s.score, Rank: 0, Quarters: [first, second, third, s.score - first - second - third, 0],
      Stats: {
        offYardsGained: pass + rush, offPassYards: pass, offRushYards: rush, completions: done, passAttempts: att, rushes: 26, offYardsPerPlay: (pass + rush) / (att + 26),
        offFirstdown: 12 + td, thirdDownConversions: 4 + k, thirdDowns: 11, fourthDownConversions: k, fourthDowns: 1, turnovers: picks, penalties: 3, penaltyYards: 25, possessionSeconds: seconds,
      },
    };
    const wr = Math.round(pass * 0.6), abbrev = s.team.slice(0, 4).toUpperCase();
    const player = (n: number, Position: number, Stats: Record<string, number>) => ({ Name: names[(seed + n + k * 5) % names.length], TeamAbbrev: abbrev, Position, Stats });
    return { raw, picks, players: (theirPicks: number) => [
      player(0, 0, { passAttempts: att, passCompletion: done, passYards: pass, passTD, passINT: picks }),
      player(1, 1, { rushAttempts: 26, rushYards: rush, rushTD }),
      player(2, 2, { receiveReceptions: done - 6, receivingYards: wr, receiveTouchdowns: passTD }),
      player(3, 3, { receiveReceptions: 6, receivingYards: pass - wr }),
      player(4, 4, { defenseTotalTackles: 9, defenseTacklesForLoss: 2, defenseSacks: 1 }),
      player(5, 5, { defenseTotalTackles: 5, defenseInterceptions: theirPicks, defensePassDeflections: 1 }),
      player(6, 6, { kickFieldGoalAttempts: fg, kickFieldGoalsMade: fg, kickXPAttempts: td, kickXPMade: td }),
    ] };
  };
  const away = side(g.away, 0), home = side(g.home, 1);
  const user = (s: Game["home"]) => rec.snapshot.members.find((m) => m.id === s.memberId)?.name ?? null;
  return readBox({ Away: away.raw, Home: home.raw, Positions, Players: [...away.players(home.picks), ...home.players(away.picks)] }, { away: user(g.away), home: user(g.home) });
}

/** Two made-up finished seasons. */
export function demoHistory(): HistoryData {
  const t = (name: string) => ({ name, user: people.find(([, team]) => team === name)?.[0] ?? null });
  const game = (kind: "national" | "conference", season: number, title: string, team: string, opponent: string, score: string): HistoryItem =>
    ({ kind, season, title, team: t(team), winner: null, opponent: t(opponent), score });
  const award = (season: number, title: string, winner: string, team: string): HistoryItem =>
    ({ kind: "award", season, title, team: t(team), winner, opponent: null, score: null });
  return { items: [
    game("national", 2026, "", "Ohio State", "Texas", "34-31"),
    game("conference", 2026, "SEC", "Texas", "Georgia", "28-17"), game("conference", 2026, "Big Ten", "Ohio State", "Oregon", "38-35"),
    game("conference", 2026, "ACC", "Clemson", "Miami", "24-20"), game("conference", 2026, "Big 12", "Utah", "Baylor", "41-13"),
    award(2026, "Heisman Trophy", "Quincy Sloan, QB", "Ohio State"), award(2026, "Doak Walker Award", "Colt Mabry, HB", "Georgia"), award(2026, "Biletnikoff Award", "Beau Kirby, WR", "LSU"),
    game("national", 2025, "", "Georgia", "Ohio State", "27-23"),
    game("conference", 2025, "SEC", "Georgia", "LSU", "31-10"), game("conference", 2025, "Big Ten", "Ohio State", "Penn State", "20-16"),
    game("conference", 2025, "ACC", "Miami", "Duke", "45-21"), game("conference", 2025, "Big 12", "Utah", "Kansas State", "30-27"),
    award(2025, "Heisman Trophy", "Colt Mabry, HB", "Georgia"), award(2025, "Davey O'Brien Award", "Jamal Harden, QB", "Texas"),
  ] };
}

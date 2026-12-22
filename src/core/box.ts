// One game's box score. Dynasty API passes on the game's own layout without
// documenting it; the names here come from a real one (see test/box.test.ts).

export interface BoxTeam {
  team: string;
  /** The user coaching it; null for a computer team. */
  user: string | null;
  /** null outside the Top 25. */
  rank: number | null;
  score: number;
  /** Four quarters, plus overtime when there was one. */
  quarters: number[];
}

export interface BoxScore {
  away: BoxTeam;
  home: BoxTeam;
  teamStats: { label: string; away: string; home: string }[];
  sections: { title: string; columns: string[]; rows: { name: string; about: string; values: string[] }[] }[];
}

type Stats = Record<string, number>;
interface RawSide { Name: string; Score: number; Quarters?: number[]; Rank?: number; Stats?: Stats }
interface RawPlayer { Name: string; TeamAbbrev?: string; Position?: number; Stats?: Stats }
export interface RawBox { Home: RawSide; Away: RawSide; Players?: RawPlayer[]; Positions?: string[] }

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const plain = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });

/** Each row names the stats it needs; it is left out if the game didn't send them. */
const TEAM_ROWS: [label: string, needs: string[], show?: (...n: number[]) => string][] = [
  ["Total yards", ["offYardsGained"]],
  ["Passing yards", ["offPassYards"]],
  ["Completions", ["completions", "passAttempts"], (a, b) => `${a}/${b}`],
  ["Rushing yards", ["offRushYards"]],
  ["Rushes", ["rushes"]],
  ["Yards per play", ["offYardsPerPlay"], (n) => n.toFixed(1)],
  ["First downs", ["offFirstdown"]],
  ["Third downs", ["thirdDownConversions", "thirdDowns"], (a, b) => `${a}/${b}`],
  ["Fourth downs", ["fourthDownConversions", "fourthDowns"], (a, b) => `${a}/${b}`],
  ["Turnovers", ["turnovers"]],
  ["Penalties", ["penalties", "penaltyYards"], (a, b) => `${a} for ${b}`],
  ["Possession", ["possessionSeconds"], clock],
];

interface Section {
  title: string;
  columns: [heading: string, value: (s: Stat) => number | string][];
  /** Whether a player belongs here at all. */
  has: (s: Stat) => boolean;
  sort: (s: Stat) => number;
  extra?: (s: Stat) => string[];
}
type Stat = (name: string) => number;
const some = (n: number, one: string, many = `${one}s`) => (n ? [`${plain(n)} ${n === 1 ? one : many}`] : []);
const returns = (s: Stat, what: "Attempts" | "Yards") => s(`kickReturn${what}`) + s(`puntReturn${what}`);

const SECTIONS: Section[] = [
  {
    title: "Passing", has: (s) => s("passAttempts") > 0, sort: (s) => s("passYards"),
    columns: [["C/A", (s) => `${s("passCompletion")}/${s("passAttempts")}`], ["Yds", (s) => s("passYards")], ["TD", (s) => s("passTD")], ["INT", (s) => s("passINT")]],
  },
  {
    title: "Rushing", has: (s) => s("rushAttempts") > 0, sort: (s) => s("rushYards"),
    columns: [["Att", (s) => s("rushAttempts")], ["Yds", (s) => s("rushYards")], ["TD", (s) => s("rushTD")]],
    extra: (s) => some(s("rushFumbles"), "fumble"),
  },
  {
    title: "Receiving", has: (s) => s("receiveReceptions") > 0, sort: (s) => s("receivingYards"),
    columns: [["Rec", (s) => s("receiveReceptions")], ["Yds", (s) => s("receivingYards")], ["TD", (s) => s("receiveTouchdowns")]],
  },
  {
    title: "Defense", sort: (s) => s("defenseTotalTackles"),
    has: (s) => ["TotalTackles", "Sacks", "Interceptions", "PassDeflections", "FumbleForced", "FumbleRecoveries", "Touchdowns"].some((x) => s(`defense${x}`) > 0),
    columns: [["Tkl", (s) => s("defenseTotalTackles")], ["TFL", (s) => s("defenseTacklesForLoss")], ["Sack", (s) => s("defenseSacks")], ["INT", (s) => s("defenseInterceptions")]],
    extra: (s) => [
      ...some(s("defenseTouchdowns"), "touchdown"), ...some(s("defenseFumbleForced"), "forced fumble"),
      ...some(s("defenseFumbleRecoveries"), "fumble recovery", "fumble recoveries"), ...some(s("defensePassDeflections"), "pass broken up", "passes broken up"),
    ],
  },
  {
    title: "Kicking", has: (s) => s("kickFieldGoalAttempts") + s("kickXPAttempts") > 0, sort: (s) => s("kickFieldGoalsMade") * 3 + s("kickXPMade"),
    columns: [["FG", (s) => `${s("kickFieldGoalsMade")}/${s("kickFieldGoalAttempts")}`], ["XP", (s) => `${s("kickXPMade")}/${s("kickXPAttempts")}`]],
  },
  {
    title: "Returns", has: (s) => returns(s, "Attempts") > 0, sort: (s) => returns(s, "Yards"),
    columns: [["No.", (s) => returns(s, "Attempts")], ["Yds", (s) => returns(s, "Yards")], ["TD", (s) => s("kickReturnTouchdowns") + s("puntReturnTouchdown")]],
  },
];

export function readBox(raw: unknown, users: { away: string | null; home: string | null }): BoxScore {
  const box = raw as Partial<RawBox> | null | undefined;
  if (typeof box?.Home?.Score !== "number" || typeof box.Away?.Score !== "number") throw new Error("box score: layout not recognised");
  const { Home, Away } = box as RawBox;
  const overtime = [Home, Away].some((t) => t.Quarters?.[4]);
  const team = (t: RawSide, user: string | null): BoxTeam => ({
    team: t.Name, user, score: t.Score, rank: t.Rank && t.Rank >= 1 && t.Rank <= 25 ? t.Rank : null,
    quarters: (t.Quarters ?? []).slice(0, overtime ? 5 : 4),
  });

  const players = (box.Players ?? []).filter((p) => p?.Stats);
  return {
    away: team(Away, users.away),
    home: team(Home, users.home),
    teamStats: TEAM_ROWS.flatMap(([label, needs, show = plain]) => {
      const read = (t: RawSide) => needs.map((n) => t.Stats?.[n]);
      const [a, h] = [read(Away), read(Home)];
      const all = (x: (number | undefined)[]): x is number[] => x.every((n) => typeof n === "number");
      return all(a) && all(h) ? [{ label, away: show(...a), home: show(...h) }] : [];
    }),
    sections: SECTIONS.map((sec) => ({
      title: sec.title,
      columns: sec.columns.map(([heading]) => heading),
      rows: players
        .map((p) => ({ p, s: ((name) => p.Stats![name] ?? 0) as Stat }))
        .filter(({ s }) => sec.has(s))
        .sort((x, y) => sec.sort(y.s) - sec.sort(x.s))
        .map(({ p, s }) => ({
          name: p.Name,
          about: [[box.Positions?.[p.Position ?? -1], p.TeamAbbrev].filter(Boolean).join(", "), ...(sec.extra?.(s) ?? [])].filter(Boolean).join(". "),
          values: sec.columns.map(([, value]) => { const v = value(s); return typeof v === "number" ? plain(v) : v; }),
        })),
    })).filter((sec) => sec.rows.length),
  };
}

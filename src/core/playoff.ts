// The playoff picture: who'd be in the 12-team field if the season ended today.
// The rules are the 2026 season's: champions of the four power conferences, the
// best team from the smaller ones, Notre Dame if it's in the top 12, then the
// best of the rest, all seeded by ranking.
import type { Member } from "./types.ts";

export interface TeamRow {
  team: string;
  memberId: string | null;
  conference: string;
  /** 0 outside the Top 25. */
  rank: number;
  wins: number;
  losses: number;
  confWins: number;
  confLosses: number;
}

export interface PlayoffInfo {
  /** Every user, closest to the field first. */
  users: { id: string; name: string; team: string; status: "in" | "bubble" | "out"; seed: number | null; about: string }[];
  field: { seed: number; name: string; user: boolean; about: string }[];
  /** First-round games, such as "#12 Boise State at #5 Texas". */
  games: string[];
}

const FIELD = 12;
const BYES = 4;
/** How many of the first teams out count as on the bubble. */
const BUBBLE = 4;
const POWER = new Set(["acc", "sec", "bigten", "big10", "b1g", "big12", "bigtwelve", "bigxii"]);

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/conference$/, "");
const independent = (t: TeamRow) => !plain(t.conference) || plain(t.conference).startsWith("ind");
const power = (t: TeamRow) => POWER.has(plain(t.conference));
const pct = (w: number, l: number) => (w + l ? w / (w + l) : 0);
const ordinal = (n: number) => `${n}${["th", "st", "nd", "rd"][n] ?? "th"}`;

export function playoffPicture(members: Member[], teams: TeamRow[]): PlayoffInfo | null {
  // The Top 25 comes first; past it, records are all there is to go on.
  const order = [...teams].sort((x, y) => (x.rank || 99) - (y.rank || 99) || pct(y.wins, y.losses) - pct(x.wins, x.losses) || y.wins - x.wins);
  if (!order.some((t) => t.wins + t.losses) || order.filter((t) => t.rank).length < FIELD) return null;

  const why = new Map<TeamRow, string>();
  for (const conference of new Set(order.filter(power).map((t) => t.conference))) {
    // Sorting keeps ranking order between teams with the same conference record.
    const [leader] = order.filter((t) => t.conference === conference)
      .sort((x, y) => pct(y.confWins, y.confLosses) - pct(x.confWins, x.confLosses) || y.confWins - x.confWins);
    why.set(leader, `leads the ${conference}`);
  }
  const small = order.find((t) => !power(t) && !independent(t));
  if (small) why.set(small, "best of the smaller conferences");
  const irish = order.slice(0, FIELD).find((t) => plain(t.team) === "notredame" && independent(t));
  if (irish) why.set(irish, "automatic in the top 12");
  const spots = FIELD - why.size;
  const atLarge = order.filter((t) => !why.has(t)).slice(0, spots);
  const field = order.filter((t) => why.has(t) || atLarge.includes(t));
  const out = order.filter((t) => !field.includes(t));

  const user = (t: TeamRow) => members.find((m) => m.id === t.memberId);
  const name = (t: TeamRow) => (user(t) ? `${user(t)!.name} (${t.team})` : t.team);
  const standing = (t: TeamRow) => `${t.rank ? `Ranked #${t.rank}` : "Not ranked"}, ${t.wins}-${t.losses}`;
  const firstRound = (seed: number) => {
    if (seed <= BYES) return "First-round bye";
    const other = field[FIELD + BYES - seed];
    return seed <= (FIELD + BYES) / 2 ? `Hosts ${name(other)}` : `Plays at ${name(other)}`;
  };
  const about = (t: TeamRow, seed: number) => {
    const last = atLarge.indexOf(t) >= atLarge.length - 2 ? ", one of the last two in" : "";
    return `${standing(t)}, ${why.get(t) ?? `at large${last}`}. ${firstRound(seed)}`;
  };
  const wayIn = (t: TeamRow) =>
    // A losing team isn't winning its conference.
    !t.rank && t.confLosses >= t.confWins ? ""
    : power(t) ? ` Winning the ${t.conference} gets them in.`
    : small && !independent(t) ? ` Or pass ${name(small)} for the smaller conferences' spot.` : "";

  return {
    users: order.flatMap((t): PlayoffInfo["users"] => {
      const m = user(t);
      if (!m) return [];
      const seed = field.indexOf(t) + 1, place = out.indexOf(t) + 1;
      const base = { id: m.id, name: m.name, team: t.team };
      if (seed) return [{ ...base, status: "in", seed, about: about(t, seed) }];
      if (place <= BUBBLE) return [{ ...base, status: "bubble", seed: null, about: `${standing(t)}. ${ordinal(place)} team out.${wayIn(t)}` }];
      return [{ ...base, status: "out", seed: null, about: `${standing(t)}.${wayIn(t)}` }];
    }).sort((x, y) => (x.seed ?? 99) - (y.seed ?? 99)),
    field: field.map((t, i) => ({ seed: i + 1, name: name(t), user: !!user(t), about: about(t, i + 1) })),
    games: [5, 6, 7, 8].map((seed) => `#${FIELD + BYES + 1 - seed} ${name(field[FIELD + BYES - seed])} at #${seed} ${name(field[seed - 1])}`),
  };
}

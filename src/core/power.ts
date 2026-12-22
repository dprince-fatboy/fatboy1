// Power rankings: record, margin and who they've beaten, for finished weeks only.
import type { LeagueData, SeasonGame } from "./info.ts";
import type { Member, Side } from "./types.ts";

export interface PowerRow {
  id: string;
  name: string;
  team: string;
  /** 0 to 100. */
  score: number;
  /** Places gained since the week before; null when there's nothing to compare. */
  moved: number | null;
  /** "9-1, winning by 17 a game. Best win: #3 Texas 24-21". */
  why: string;
}

export interface PowerInfo {
  /** The last week counted. */
  through: string;
  rows: PowerRow[];
}

/** One blowout shouldn't outweigh a season. */
const MAX_MARGIN = 28;
/** How much beating an unranked computer team is worth, from 0 to 1. */
const UNRANKED = 0.2;

interface Tally { member: Member; wins: number; losses: number; ties: number; margin: number; quality: number; best: { worth: number; margin: number; text: string } | null }

export function powerRankings(members: Member[], data: LeagueData): PowerInfo | null {
  const season = data.seasons.find((s) => s.season === data.season)?.games ?? [];
  const now = season.find((g) => g.current)?.week ?? Infinity;
  // Half a week's results would reward whoever played first.
  const done = season.filter((g) => g.played && g.week < now);
  const last = Math.max(...done.map((g) => g.week));
  const rows = rank(members, done);
  if (!rows.length) return null;
  const before = rank(members, done.filter((g) => g.week < last)).map((r) => r.id);
  return {
    through: done.find((g) => g.week === last)!.label,
    rows: rows.map((r, i) => ({ ...r, moved: before.includes(r.id) ? before.indexOf(r.id) - i : null })),
  };
}

function rank(members: Member[], games: SeasonGame[]): Omit<PowerRow, "moved">[] {
  const sides = (id: string): { us: Side; them: Side }[] => games.flatMap((g) =>
    g.home.memberId === id ? [{ us: g.home, them: g.away }] : g.away.memberId === id ? [{ us: g.away, them: g.home }] : []);
  const winPct = (id: string) => {
    const all = sides(id);
    return all.reduce((n, { us, them }) => n + (us.score > them.score ? 1 : us.score === them.score ? 0.5 : 0), 0) / all.length;
  };
  const users = new Map(members.map((m) => [m.id, m]));
  /** #1 is worth 1 and #25 about half; another user is worth their record if that's more. */
  const strength = (s: Side) => Math.max(
    s.rank ? 1 - (s.rank - 1) / 48 : UNRANKED,
    s.memberId !== null && users.has(s.memberId) ? winPct(s.memberId) : 0);

  const tallies = members.flatMap((member): Tally[] => {
    const played = sides(member.id);
    if (!played.length) return [];
    const t: Tally = { member, wins: 0, losses: 0, ties: 0, margin: 0, quality: 0, best: null };
    for (const { us, them } of played) {
      const margin = us.score - them.score, worth = strength(them);
      t.margin += Math.max(-MAX_MARGIN, Math.min(MAX_MARGIN, margin));
      if (margin > 0) {
        t.wins++;
        t.quality += worth;
        if (!t.best || worth > t.best.worth || (worth === t.best.worth && margin > t.best.margin)) {
          const user = them.memberId !== null && users.get(them.memberId);
          const team = `${them.rank ? `#${them.rank} ` : ""}${them.team}`;
          t.best = { worth, margin, text: `${user ? `${user.name} (${team})` : team} ${us.score}-${them.score}` };
        }
      } else if (margin < 0) {
        t.losses++;
        // Losing to a great team costs little.
        t.quality -= 1 - worth;
      } else t.ties++;
    }
    return [t];
  });

  return tallies.map((t) => {
    const n = t.wins + t.losses + t.ties, margin = t.margin / n;
    const exact = 50 * ((t.wins + t.ties / 2) / n) + 25 * (0.5 + margin / (2 * MAX_MARGIN)) + 25 * (0.5 + t.quality / n / 2);
    const by = Math.round(Math.abs(margin));
    const record = [t.wins, t.losses, ...(t.ties ? [t.ties] : [])].join("-");
    const why = `${record}, ${by ? `${margin > 0 ? "winning" : "losing"} by ${by} a game` : "even on points"}.${t.best ? ` Best win: ${t.best.text}` : ""}`;
    return { exact, row: { id: t.member.id, name: t.member.name, team: t.member.team, score: Math.round(exact), why } };
  }).sort((x, y) => y.exact - x.exact || x.row.name.localeCompare(y.row.name)).map((x) => x.row);
}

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

export interface StoryInfo {
  /** Finished weeks, oldest first. */
  weeks: string[];
  /** Everyone's place after each week; null before their first game. In today's order. */
  lines: { id: string; name: string; places: (number | null)[] }[];
  /** Such as "Biggest climb: Mike, 6th to 2nd after Week 4". */
  moments: string[];
}

const place = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** Finished weeks only: half a week's results would reward whoever played first. */
export function finished(data: LeagueData, year = data.season): SeasonGame[] {
  const season = data.seasons.find((s) => s.season === year)?.games ?? [];
  const now = season.find((g) => g.current)?.week ?? Infinity;
  return season.filter((g) => g.played && g.week < now);
}

/** The season so far as places in the power rankings; null until there are two weeks to compare. */
export function seasonStory(members: Member[], data: LeagueData): StoryInfo | null {
  const done = finished(data);
  const cuts = [...new Set(done.map((g) => g.week))].sort((x, y) => x - y)
    .map((week) => ({ week, ids: rank(members, done.filter((g) => g.week <= week)).map((r) => r.id) }))
    .filter((c) => c.ids.length);
  if (cuts.length < 2) return null;
  const weeks = cuts.map(({ week }) => {
    const labels = new Set(done.filter((g) => g.week === week).map((g) => g.label));
    // Bowls share a week, so one bowl's name doesn't fit them all.
    return labels.size === 1 ? [...labels][0] : "Bowls";
  });
  const nameOf = new Map(members.map((m) => [m.id, m.name]));
  const lines = cuts.at(-1)!.ids.map((id) => ({
    id, name: nameOf.get(id)!, places: cuts.map((c) => (c.ids.includes(id) ? c.ids.indexOf(id) + 1 : null)),
  }));

  const moves = lines.flatMap((l) => l.places.flatMap((to, i) => {
    const from = i ? l.places[i - 1] : null;
    return from && to ? [{ by: from - to, text: `${l.name}, ${place(from)} to ${place(to)}${weeks[i] && ` after ${weeks[i]}`}` }] : [];
  }));
  const top = lines.map((l) => ({ name: l.name, n: l.places.filter((p) => p === 1).length }));
  const most = Math.max(...top.map((t) => t.n));
  const climb = moves.reduce((x, y) => (y.by > x.by ? y : x), { by: 0, text: "" });
  const fall = moves.reduce((x, y) => (y.by < x.by ? y : x), { by: 0, text: "" });
  return {
    weeks, lines,
    moments: [
      `Most weeks at No. 1: ${top.filter((t) => t.n === most).map((t) => t.name).join(" and ")}, ${most}`,
      ...(climb.by ? [`Biggest climb: ${climb.text}`] : []),
      ...(fall.by ? [`Biggest fall: ${fall.text}`] : []),
    ],
  };
}

export function powerRankings(members: Member[], data: LeagueData): PowerInfo | null {
  const done = finished(data);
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

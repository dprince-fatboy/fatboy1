// The weekly recap: last week's user games, boiled down for the page, phones and the group chat.
import type { Game, LeagueRecord, Side, Week } from "./types.ts";

export interface TopPlayer { stat: string; name: string; memberId: string; line: string }

/** The best passer, rusher and receiver on users' teams, from raw box scores. */
export function topPlayers(games: { raw: unknown; users: Map<number, string> }[]): TopPlayer[] {
  const all = games.flatMap(({ raw, users }) => {
    const players = (raw as { Players?: unknown } | null)?.Players;
    return (Array.isArray(players) ? players : []).flatMap((p: { Name: string; Team: number; Stats?: Record<string, number> }) =>
      p?.Stats && users.has(p.Team) ? [{ name: p.Name, memberId: users.get(p.Team)!, stats: p.Stats }] : []);
  });
  return ([["Top passer", "passYards", "passTD"], ["Top rusher", "rushYards", "rushTD"], ["Top receiver", "receivingYards", "receiveTouchdowns"]] as const)
    .flatMap(([stat, yards, tds]) => {
      const best = all.reduce<(typeof all)[number] | null>((x, y) => ((y.stats[yards] ?? 0) > (x?.stats[yards] ?? 0) ? y : x), null);
      if (!best) return [];
      const td = best.stats[tds] ?? 0;
      return [{ stat, name: best.name, memberId: best.memberId, line: `${best.stats[yards]} yards${td ? `, ${td} TD` : ""}` }];
    });
}

/** How long to wait for every score and box score before making the recap anyway. */
export const RECAP_WAIT_MS = 90 * 60_000;
export const recapReady = (week: Week, since: number, now: number) => week.games.every((g) => g.played && g.box) || now - since >= RECAP_WAIT_MS;

export interface Recap { label: string; lines: string[] }

/** The recap on the page, and the one being waited for. */
export interface RecapState {
  weekId: string;
  weekLabel: string;
  /** Last week, until its recap is made. */
  pending: { label: string; since: number; /** Finished before recaps were kept, so nobody is told. */ old: boolean } | null;
  /** Stays up until the next one is ready. */
  shown: Recap | null;
  /** Its top players have been saved for the yearbook. */
  noted?: boolean;
}

export function planRecap(rec: LeagueRecord, state: RecapState | undefined, now: number): { due: Week | null; state: RecapState } {
  const { week, lastWeek } = rec.snapshot;
  const next: RecapState = state?.weekId === week.id ? state : {
    weekId: week.id, weekLabel: week.label, shown: state?.shown ?? null,
    pending: lastWeek ? { label: lastWeek.label || state?.weekLabel || "Last week", since: now, old: !state } : null,
  };
  const { pending } = next;
  return { due: pending && lastWeek && (pending.old || recapReady(lastWeek, pending.since, now)) ? lastWeek : null, state: next };
}

/** `esc` protects names from a chat's formatting. */
export function recapLines(rec: LeagueRecord, games: Game[], top: TopPlayer[], esc: (s: string) => string = (s) => s): string[] {
  const members = rec.snapshot.members.filter((m) => !m.tracker);
  const user = (id: string | null) => members.find((m) => m.id === id);
  const label = (s: Side) => {
    const rank = s.rank ? `#${s.rank} ` : "", m = user(s.memberId);
    return m ? `${esc(m.name)} (${rank}${esc(s.team)})` : `${rank}${esc(s.team)}`;
  };
  const done = games.filter((g) => g.played && (user(g.home.memberId) || user(g.away.memberId))).map((g) => {
    const [won, lost] = g.home.score >= g.away.score ? [g.home, g.away] : [g.away, g.home];
    return { won, lost, margin: won.score - lost.score };
  });
  if (!done.length) return [];

  type Result = (typeof done)[number];
  const used = new Set<Result>();
  // A game is only worth one line, so each looks among those not yet mentioned.
  const pick = (title: string, from: Result[], score: (r: Result) => number, text: (r: Result) => string) => {
    const best = from.filter((r) => !used.has(r)).sort((x, y) => score(y) - score(x))[0];
    if (!best) return [];
    used.add(best);
    return [`${title}: ${text(best)}`];
  };
  const beat = (r: Result) => `${label(r.won)} beat ${label(r.lost)} ${r.won.score}-${r.lost.score}`;
  const place = (s: Side) => s.rank || 40;
  const decided = done.filter((r) => r.margin > 0);
  const wins = decided.filter((r) => user(r.won.memberId)).length, losses = decided.filter((r) => user(r.lost.memberId)).length;

  return [
    `Users went ${wins}-${losses}${decided.length < done.length ? ` with ${done.length - decided.length} tied` : ""}`,
    ...pick("Biggest upset", decided.filter((r) => r.lost.rank && place(r.won) - place(r.lost) >= 5), (r) => place(r.won) - place(r.lost), beat),
    ...pick("Biggest win", decided.filter((r) => user(r.won.memberId)), (r) => r.margin, beat),
    ...pick("Toughest loss", decided.filter((r) => user(r.lost.memberId)), (r) => r.margin, (r) => `${label(r.lost)} lost to ${label(r.won)} ${r.won.score}-${r.lost.score}`),
    ...pick("Closest game", decided.filter((r) => r.margin <= 8), (r) => -r.margin, beat),
    ...top.filter((p) => user(p.memberId)).map((p) => `${p.stat}: ${esc(p.name)} (${esc(user(p.memberId)!.name)}), ${p.line}`),
  ];
}

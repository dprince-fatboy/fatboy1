// Which phone notifications to send, and to whom. No I/O.
import { newFinals, type Final } from "./finals.ts";
import { buildView } from "./league.ts";
import { REMIND_MS } from "./posts.ts";
import type { LeagueRecord, Row } from "./types.ts";

export const ALERTS = {
  final: "Another user's game is final",
  week: "A new week starts",
  recap: "The weekly recap is ready",
  last: "Everyone's waiting on me",
  deadline: "The advance is close and I'm not done",
  opponent: "A user I still have to play is ready",
} as const;
export type AlertKind = keyof typeof ALERTS;

export interface Alert { memberId: string; kind: AlertKind; title: string; body: string; /** Notifications with the same tag replace each other. */ tag?: string }

export interface AlertState {
  weekId: string;
  /** The week everything below is about. */
  label: string;
  /** The last week announced. */
  announced: string;
  /** Who has been told what this week, such as "last:u1". */
  told: string[];
  /** The deadline last warned about. */
  warned: number | null;
  /** Users whose result this week has been reported. Missing if scores weren't being followed yet. */
  scored?: string[];
}

export function planAlerts(rec: LeagueRecord, state: AlertState | undefined, now: number): { alerts: Alert[]; state: AlertState } {
  const s = rec.snapshot;
  const view = buildView(rec, "player", now);
  const { rows, weekLabel } = view;
  const week = rec.advance ? s.nextWeek : s.week;
  const alerts: Alert[] = [];
  const told = new Set(state?.label === weekLabel ? state.told : []);
  const tell = (kind: AlertKind, r: Row, title: string, body: string) => {
    if (told.has(`${kind}:${r.id}`)) return;
    told.add(`${kind}:${r.id}`);
    alerts.push({ memberId: r.id, kind, title, body });
  };
  /** The other user in a user vs. user game. */
  const opponentOf = (r: Row) => {
    const g = week?.games.find((x) => x.home.memberId === r.id || x.away.memberId === r.id);
    const id = g && (g.home.memberId === r.id ? g.away.memberId : g.home.memberId);
    return id ? rows.find((x) => x.id === id) : undefined;
  };

  const started = rec.advance ? s.nextWeek : state && s.week.id !== state.weekId ? s.week : null;
  const fresh = !!started && started.label !== state?.announced;
  if (fresh)
    for (const r of rows) {
      const rival = opponentOf(r);
      const place = r.opponent?.replace(/^vs /, "against ");
      tell("week", r, `${started.label} has started`,
        started.noGames ? "No games. Just ready up."
        : rival ? `You play ${rival.name}, ${place}.`
        : place ? `You play ${place}.`
        : started.gamesUnknown ? "Check the page for the latest." : "You have a bye. Just ready up.");
    }

  const members = s.members.filter((m) => !m.tracker);
  const moved = !!state && s.week.id !== state.weekId;
  const tellFinals = (label: string, finals: Final[]) => {
    for (const m of members) {
      // Nobody needs telling about their own game.
      const news = finals.filter((f) => !f.ids.includes(m.id));
      if (news.length)
        alerts.push({
          memberId: m.id, kind: "final", title: `${label} ${news.length > 1 ? "finals" : "final"}`,
          body: news.map((f) => f.text).join("\n").slice(0, 1500), tag: `final:${label}:${news[0].ids.join("-")}`,
        });
    }
  };
  // Games finished just before the advance may never have been seen as this week's.
  if (moved && state.scored && s.lastWeek) tellFinals(s.lastWeek.label || "Last week's", newFinals(members, s.lastWeek, new Set(state.scored), false));
  const scored = new Set(moved ? [] : state?.scored);
  const finals = newFinals(members, s.week, scored, true);
  if (state?.scored) tellFinals(s.week.label, finals);

  // A fresh week can't be anyone's fault yet.
  if (!fresh && rows.length > 1) {
    const toPlay = rows.filter((r) => r.status === "not_played");
    const holding = rows.filter((r) => r.status !== "ready" && r.status !== "autopilot");
    if (toPlay.length === 1) tell("last", toPlay[0], "You're the last one left to play", `Everyone else is done with ${weekLabel}.`);
    else if (toPlay.length === 2 && opponentOf(toPlay[0]) === toPlay[1])
      for (const r of toPlay) tell("last", r, "Yours is the last game left", `Everyone else is done with ${weekLabel}. You play ${opponentOf(r)!.name}.`);
    else if (!toPlay.length && holding.length === 1) tell("last", holding[0], "Everyone's waiting on you", `You're the only one who hasn't readied up for ${weekLabel}.`);

    for (const r of toPlay) {
      const rival = opponentOf(r);
      if (rival?.status === "ready") tell("opponent", r, `${rival.name} is ready`, `You two still have to play in ${weekLabel}.`);
    }
  }

  let warned = state?.warned ?? null;
  const { deadline } = rec;
  if (deadline && deadline !== warned && now >= deadline - REMIND_MS && now < deadline) {
    warned = deadline;
    const min = Math.round((deadline - now) / 60_000), h = Math.round(min / 60);
    const left = min < 90 ? `${min} ${min === 1 ? "minute" : "minutes"}` : `${h} hours`;
    for (const r of rows)
      if (r.status === "not_played") alerts.push({ memberId: r.id, kind: "deadline", title: `The advance is in about ${left}`, body: `You haven't played your ${weekLabel} game.` });
      else if (r.status !== "ready" && r.status !== "autopilot") alerts.push({ memberId: r.id, kind: "deadline", title: `The advance is in about ${left}`, body: "You still need to ready up." });
  }

  return {
    // The first look only takes note, instead of announcing old news.
    alerts: state ? alerts : [],
    state: { weekId: s.week.id, label: weekLabel, announced: started?.label ?? state?.announced ?? weekLabel, told: [...told], warned, scored: [...scored] },
  };
}

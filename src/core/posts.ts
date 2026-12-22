// What to say in the group chat, and what has already been said. No I/O.
import { buildView, reminderText } from "./league.ts";
import type { PowerInfo } from "./power.ts";
import { recapLines, type TopPlayer } from "./recap.ts";
import type { Game, LeagueRecord, Member, Side, Week } from "./types.ts";

export interface PostState {
  /** The week the scores below belong to. */
  weekId: string;
  weekLabel: string;
  /** Users whose result this week has been posted. */
  scored: string[];
  /** Label of the last week announced, so one started by hand isn't announced twice. */
  announced: string;
  /** The deadline last reminded about. */
  reminded: number | null;
  /** Last week's recap, until it has gone out. */
  recap?: { label: string; since: number };
}

/** How long to wait for every score and box score before sending the recap anyway. */
export const RECAP_WAIT_MS = 90 * 60_000;
/** How long before the advance the reminder goes out. */
export const REMIND_MS = 3 * 60 * 60_000;

// Gamertags may hold characters Discord would treat as formatting.
const esc = (s: string) => s.replace(/[\\*_~`|[\]<>#]/g, "\\$&");
/** Discord shows this in each reader's own time zone. */
const time = (ms: number, style: "F" | "R") => `<t:${Math.floor(ms / 1000)}:${style}>`;

/** Long enough for most leagues, short enough for one message. */
const POWER_SHOWN = 12;

function powerLines({ rows }: PowerInfo): string[] {
  const more = rows.length - POWER_SHOWN;
  return [
    ...rows.slice(0, POWER_SHOWN).map((r, i) =>
      `${i + 1}. ${esc(r.name)} (${esc(r.team)}), ${r.score}${r.moved ? `, ${r.moved > 0 ? "up" : "down"} ${Math.abs(r.moved)}` : ""}`),
    ...(more > 0 ? [`The other ${more} are on the League tab.`] : []),
  ];
}

/** Last week, once its recap should go out. */
export function recapDue(rec: LeagueRecord, state: PostState | undefined, now: number): Week | null {
  const { week, lastWeek } = rec.snapshot;
  if (!state?.recap || !lastWeek || state.weekId !== week.id) return null;
  return lastWeek.games.every((g) => g.played && g.box) || now - state.recap.since >= RECAP_WAIT_MS ? lastWeek : null;
}

/** The message to send now, if any, and what to remember once it has gone out. */
export function planPost(rec: LeagueRecord, state: PostState | undefined, now: number, top: TopPlayer[] = [], power: PowerInfo | null = null): { text: string | null; state: PostState } {
  const s = rec.snapshot;
  const members = s.members.filter((m) => !m.tracker);
  const user = (id: string | null) => members.find((m) => m.id === id);
  const label = (side: Side) => {
    const m = user(side.memberId);
    return m ? `${esc(m.name)} (${esc(side.team)})` : esc(side.team);
  };
  const has = (g: Game, m: Member) => g.home.memberId === m.id || g.away.memberId === m.id;

  const finals = (week: Week, done: Set<string>, results: boolean) => members.flatMap((m) => {
    const g = week.games.find((x) => has(x, m));
    if (done.has(m.id) || !(g?.played || (results && m.result))) return [];
    for (const id of g ? [g.home.memberId, g.away.memberId] : [m.id]) if (id) done.add(id);
    if (g?.played) {
      const [w, l] = g.home.score >= g.away.score ? [g.home, g.away] : [g.away, g.home];
      return [`${label(w)} ${w.score === l.score ? "tied" : "beat"} ${label(l)} ${w.score}-${l.score}`];
    }
    // The member list can know a result before the schedule does.
    const [, wl, score] = m.result!.match(/^([WLT])\s+(.*)$/) ?? [];
    const them = g && (g.home.memberId === m.id ? g.away : g.home);
    const verb = wl === "W" ? "beat" : wl === "L" ? "lost to" : "tied";
    const me = `${esc(m.name)} (${esc(m.team)})`;
    return [!wl ? `${me}: ${esc(m.result!)}` : them ? `${me} ${verb} ${label(them)} ${score}` : `${me} ${wl === "W" ? "won" : wl === "L" ? "lost" : "tied"} ${score}`];
  });

  if (!state) {
    // Start from here, instead of posting everything that already happened.
    const scored = new Set<string>();
    finals(s.week, scored, true);
    return {
      text: `**The league page is connected.** Final scores, new weeks and advance reminders for ${esc(s.leagueName)} will show up here.`,
      state: { weekId: s.week.id, weekLabel: s.week.label, scored: [...scored], announced: rec.advance ? (s.nextWeek?.label ?? s.week.label) : s.week.label, reminded: null },
    };
  }

  const next = { ...state };
  const parts: string[] = [];
  const post = (title: string, lines: string[]) => lines.length && parts.push([`**${title}**`, ...lines].join("\n"));

  const moved = s.week.id !== state.weekId;
  if (moved) {
    // Games finished just before the advance may never have been seen as this week's.
    if (s.lastWeek) {
      const same = !s.lastWeek.label || s.lastWeek.label === state.weekLabel;
      post(`${s.lastWeek.label || state.weekLabel} finals`, finals(s.lastWeek, new Set(same ? state.scored : []), false));
    }
    Object.assign(next, { weekId: s.week.id, weekLabel: s.week.label, scored: [] });
    // Box scores can arrive after the advance, so the recap follows separately.
    delete next.recap;
    if (s.lastWeek) next.recap = { label: s.lastWeek.label || state.weekLabel, since: now };
  }
  const last = recapDue(rec, state, now);
  if (last) {
    post(`${esc(state.recap!.label)} recap`, recapLines(rec, last.games, top, esc));
    // Rankings that couldn't be refreshed would still be for an older week.
    if (power?.through === state.recap!.label) post("Power rankings", powerLines(power));
    delete next.recap;
  }
  const scored = new Set(next.scored);
  post(`${s.week.label} ${moved || !rec.advance ? "final" : "late final"}`, finals(s.week, scored, true));
  next.scored = [...scored];

  const started = rec.advance ? s.nextWeek : moved ? s.week : null;
  if (started && started.label !== state.announced) {
    next.announced = started.label;
    const games = started.games.filter((g) => user(g.home.memberId) && user(g.away.memberId));
    const byes = started.noGames || started.gamesUnknown ? [] : members.filter((m) => !started.games.some((g) => has(g, m)));
    post(`${esc(started.label)} has started`, [
      ...(started.noGames ? ["No games. Just ready up."]
        : started.gamesUnknown ? []
        : games.length ? games.map((g) => `${label(g.away)} at ${label(g.home)}`)
        : ["No user vs. user games."]),
      ...(byes.length ? [`Bye: ${byes.map((m) => esc(m.name)).join(", ")}`] : []),
      ...(rec.deadline && rec.deadline > now ? [`Advance is ${time(rec.deadline, "F")}`] : []),
    ].concat(started.gamesUnknown ? ["Check the game for matchups."] : []));
  }

  const { deadline } = rec;
  if (deadline && deadline !== state.reminded && now >= deadline - REMIND_MS && now < deadline) {
    const view = buildView(rec, "player", now);
    // Once everyone is ready there's nobody to chase.
    if (view.rows.some((r) => r.status !== "ready" && r.status !== "autopilot")) {
      next.reminded = deadline;
      post(`Advance ${time(deadline, "R")}`, [esc(reminderText(view, null)), `Last update from the game: ${time(s.syncedAt, "R")}`]);
    }
  }
  return { text: parts.length ? parts.join("\n\n").slice(0, 2000) : null, state: next };
}

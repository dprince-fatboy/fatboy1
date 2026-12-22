/** What the game last told us. Replaced whole on every sync. */
export interface Snapshot {
  leagueName: string;
  /** Epoch ms of the sync this came from. */
  syncedAt: number;
  /** How often syncs are expected; decides when the page warns. */
  syncEveryMs: number;
  /** The most recent sync attempt failed, so this is older data. */
  syncFailed: boolean;
  members: Member[];
  week: Week;
  /** Used to show matchups after "We advanced", before the game catches up. */
  nextWeek: Week | null;
  /** The week before, for scores that came in with the advance. */
  lastWeek?: Week | null;
}

export interface Member {
  id: string;
  name: string;
  team: string;
  ready: boolean;
  autopilot: boolean;
  /** The syncing service's own account. Never shown. */
  tracker: boolean;
  /** This week's result from the game's own member list, such as "W 35-7". */
  result?: string | null;
  /** What the source said about this week's game, word for word. */
  sourceNote?: string;
}

export interface Week {
  id: string;
  label: string;
  games: Game[];
  /** A stage where nobody plays, such as the offseason. */
  noGames?: boolean;
  /** Games exist, but we couldn't tell which ones belong to this week. */
  gamesUnknown?: boolean;
}

export interface Game {
  home: Side;
  away: Side;
  played: boolean;
  /** Which box score to ask for, when there is one. */
  box?: string;
}

export interface Side {
  team: string;
  /** null for a computer-controlled team. */
  memberId: string | null;
  score: number;
  /** Top 25 rank going into the game. */
  rank?: number;
}

/** "I played my game", for the current week only. */
export interface Tap {
  memberId: string;
  byId: string;
  at: number;
}

/** Regular advance times. */
export interface Schedule {
  /** 0 is Sunday. */
  days: number[];
  /** "21:00" on the clocks in `zone`. */
  time: string;
  zone: string;
}

export interface LeagueRecord {
  snapshot: Snapshot;
  taps: Tap[];
  deadline: number | null;
  schedule?: Schedule | null;
  /** This week's scheduled deadline, even if the commissioner picked another. */
  automatic?: number | null;
  /** Set by "We advanced" until a sync shows a new week. */
  advance: { fromWeekId: string; previous: { taps: Tap[]; deadline: number | null; automatic?: number | null } } | null;
}

export type Role = "player" | "commissioner";

export type Action =
  | { type: "mark"; weekKey: string; memberId: string; byId: string }
  | { type: "unmark"; weekKey: string; memberId: string }
  | { type: "setDeadline"; weekKey: string; at: number | null }
  | { type: "setSchedule"; weekKey: string; schedule: Schedule | null }
  | { type: "backToSchedule"; weekKey: string }
  | { type: "advance"; weekKey: string }
  | { type: "undoAdvance"; weekKey: string };

export type Status = "not_played" | "played" | "bye" | "ready" | "autopilot";

export interface Row {
  id: string;
  name: string;
  team: string;
  status: Status;
  /** "vs Iowa" or "at Alabama"; null on a bye. */
  opponent: string | null;
  /** "W 41-10"; null until the game itself reports it. */
  result: string | null;
  /** Which box score the result opens; null when there isn't one yet. */
  box: string | null;
  /** Who tapped, when the status comes from a tap. */
  markedBy: string | null;
  /** The source's own words, for the commissioner to check a wrong status against. */
  sourceNote: string | null;
}

export interface View {
  leagueName: string;
  weekKey: string;
  weekLabel: string;
  /** Nobody plays at this stage; people only ready up. */
  noGames: boolean;
  nextWeekLabel: string | null;
  /** The week was started by hand and the game has not caught up. */
  startedByHand: boolean;
  deadline: number | null;
  syncedAt: number;
  freshness: "ok" | "stale" | "failed";
  role: Role;
  /** Regular advance times, for the commissioner. */
  schedule?: Schedule | null;
  /** The commissioner picked a different time for this week. */
  overridden?: boolean;
  /** How the group chat posts are doing, for the commissioner. */
  chat?: string;
  /** Who has notifications on, for the commissioner only. */
  phones?: { name: string; count: number; /** None of their phones get the advance warning. */ noWarning: boolean }[];
  rows: Row[];
}

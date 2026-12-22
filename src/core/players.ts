// The Stats tab: the Heisman race and season leaders on the users' teams.
import type { LeagueRecord, Role } from "./types.ts";

/** Stat boards, in page order. */
export const BOARDS = [
  "Passing yards", "Passing touchdowns", "Rushing yards", "Rushing touchdowns", "Receiving yards",
  "Receiving touchdowns", "Tackles", "Sacks", "Interceptions",
] as const;
export type Board = (typeof BOARDS)[number];

export interface PlayersData {
  /** null until the Heisman Watch has been collected. */
  heisman: {
    asOf: string;
    players: {
      rank: number; name: string; position: string; year: string; team: string; memberId: string | null;
      game: string; line: string; isNew: boolean; moved: number;
    }[];
  } | null;
  /** null until player stats have been collected. */
  leaders: {
    asOf: string;
    boards: { board: Board; players: { name: string; position: string; memberId: string; value: number }[] }[];
    /** Boards whose stat wasn't recognised, with every stat name that was sent. */
    unmatched: { boards: Board[]; sent: string[] } | null;
  } | null;
}

export interface PlayersInfo {
  heisman: { asOf: string; players: { rank: number; name: string; about: string; user: boolean; game: string; line: string; trend: string }[] } | null;
  leaders: {
    asOf: string;
    boards: { board: string; players: { name: string; about: string; value: string }[] }[];
    /** For the commissioner only. */
    note: string | null;
  } | null;
}

const PER_BOARD = 10;

export function buildPlayers(rec: LeagueRecord, data: PlayersData, role: Role): PlayersInfo {
  const byId = new Map(rec.snapshot.members.filter((m) => !m.tracker).map((m) => [m.id, m]));
  const { heisman, leaders } = data;
  return {
    heisman: heisman && {
      asOf: heisman.asOf,
      players: [...heisman.players].sort((x, y) => x.rank - y.rank).map((p) => {
        const m = p.memberId === null ? undefined : byId.get(p.memberId);
        return {
          rank: p.rank, name: p.name, user: !!m, game: p.game, line: p.line,
          about: [p.position, p.year, m ? `${m.name} (${p.team})` : p.team].filter(Boolean).join(", "),
          trend: p.isNew ? "New" : p.moved > 0 ? `Up ${p.moved}` : p.moved < 0 ? `Down ${-p.moved}` : "",
        };
      }),
    },
    leaders: leaders && {
      asOf: leaders.asOf,
      boards: leaders.boards
        .map(({ board, players }) => ({
          board,
          players: players.filter((p) => byId.has(p.memberId)).slice(0, PER_BOARD).map((p) => {
            const m = byId.get(p.memberId)!;
            return { name: p.name, about: `${p.position}, ${m.name} (${m.team})`, value: p.value.toLocaleString("en-US", { maximumFractionDigits: 1 }) };
          }),
        }))
        .filter((b) => b.players.length),
      note: role === "commissioner" && leaders.unmatched
        ? `Not recognised: ${leaders.unmatched.boards.join(", ")}. Stat names sent: ${leaders.unmatched.sent.join(", ") || "none"}.`
        : null,
    },
  };
}

// The Stats tab: the Heisman race and season leaders on the users' teams.
import type { LeagueRecord, Role } from "./types.ts";

/** Stat boards, in page order. */
export const BOARDS = [
  "Passing yards", "Passing touchdowns", "Rushing yards", "Rushing touchdowns", "Receiving yards",
  "Receiving touchdowns", "Tackles", "Sacks", "Interceptions",
] as const;
export type Board = (typeof BOARDS)[number];

export interface PlayersData {
  /** Players of the week, all season; null until collected. */
  weekly: { season: number; winners: Winner[] } | null;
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

export interface Winner {
  /** Order within the season. */
  week: number;
  /** "Week 10"; empty when it can't be told for certain. */
  label: string;
  award: string;
  conference: string;
  name: string;
  position: string;
  team: string;
  memberId: string | null;
  game: string;
  line: string;
}

export interface WinnerLine { title: string; name: string; about: string; user: boolean; game: string; line: string }

export interface PlayersInfo {
  weekly: {
    /** "2038, Week 10". */
    asOf: string;
    /** National winners and the league's own players. */
    top: WinnerLine[];
    others: WinnerLine[];
    /** The league's winners from earlier weeks, newest first. */
    earlier: string[];
  } | null;
  heisman: { asOf: string; players: { rank: number; name: string; about: string; user: boolean; game: string; line: string; trend: string }[] } | null;
  leaders: {
    asOf: string;
    boards: { board: string; players: { name: string; about: string; value: string }[] }[];
    /** For the commissioner only. */
    note: string | null;
  } | null;
}

const PER_BOARD = 10;
const NATIONAL = /national|ncaa|fbs/i;

/** With its conference, unless the name already says it. */
export const awardTitle = (w: Winner) => (!w.conference || w.award.toLowerCase().includes(w.conference.toLowerCase()) ? w.award : `${w.conference} ${w.award}`);

export function buildPlayers(rec: LeagueRecord, data: PlayersData, role: Role): PlayersInfo {
  const byId = new Map(rec.snapshot.members.filter((m) => !m.tracker).map((m) => [m.id, m]));
  const { heisman, leaders, weekly } = data;
  return {
    weekly: weekly && weeklyInfo(weekly),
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

  function weeklyInfo({ season, winners }: NonNullable<PlayersData["weekly"]>): NonNullable<PlayersInfo["weekly"]> {
    const userOf = (w: Winner) => (w.memberId === null ? undefined : byId.get(w.memberId));
    const who = (w: Winner) => (userOf(w) ? `${userOf(w)!.name} (${w.team})` : w.team);
    const title = awardTitle;
    const national = (w: Winner) => !w.conference || NATIONAL.test(title(w));
    const newest = Math.max(...winners.map((w) => w.week));
    const latest = winners.filter((w) => w.week === newest);
    const line = (w: Winner): WinnerLine => ({
      title: title(w), name: w.name, about: [w.position, who(w)].filter(Boolean).join(", "), user: !!userOf(w), game: w.game, line: w.line,
    });
    const top = latest.filter((w) => national(w) || userOf(w)).sort((x, y) => Number(national(y)) - Number(national(x)));
    return {
      asOf: [season, latest[0]?.label].filter(Boolean).join(", "),
      top: top.map(line),
      others: latest.filter((w) => !top.includes(w)).map(line),
      earlier: winners.filter((w) => w.week < newest && userOf(w)).sort((x, y) => y.week - x.week)
        .map((w) => `${w.label ? `${w.label}: ` : ""}${w.name}, ${[w.position, who(w)].filter(Boolean).join(", ")}. ${title(w)}`),
    };
  }
}

import type { HeismanRank, Period, PlayerStat } from "cfb27-dynasty";
import { expect, it } from "vitest";
import { demoPlayers, demoSnapshot } from "../src/core/demo.ts";
import { newRecord } from "../src/core/league.ts";
import { BOARDS, buildPlayers } from "../src/core/players.ts";
import type { Role } from "../src/core/types.ts";
import { toPlayers } from "../src/dynasty-api.ts";

const rec = newRecord(demoSnapshot(1e12)); // Mike u1 Texas, Dave u2 Ohio State
const keys = new Map([[10, "u1"], [20, "u2"], [99, "someone-gone"]]);
const period = { id: 1, season: 2038, season_text: "2038 Wk 9" } as Period;
const p = (name: string, team_key: number, stats: Record<string, number>) => ({ name, team_key, position: "QB", stats }) as PlayerStat;
const h = (rank: number, team_key: number, over: Partial<HeismanRank> = {}) =>
  ({ rank, name: `P${rank}`, position: "QB", class_year: "JR", team_key, team_name: "Texas", last_game: "", stat_line: "", new: false, movement: 0, ...over }) as HeismanRank;
const build = (stats: PlayerStat[] | null, role: Role = "player", heisman: HeismanRank[] | null = null) =>
  buildPlayers(rec, toPlayers({ stats: stats && { period, data: stats }, heisman: heisman && { period, data: heisman } }, keys), role);

it("ranks leaders on users' teams only and skips zeroes", () => {
  const l = build([p("A", 10, { passYards: 900 }), p("B", 20, { passYards: 1500 }), p("C", 10, { passYards: 0 }), p("D", 55, { passYards: 9000 }), p("E", 99, { passYards: 8000 })]).leaders!;
  expect(l.asOf).toBe("2038, Week 9");
  expect(l.boards).toEqual([{ board: "Passing yards", players: [{ name: "B", about: "QB, Dave (Ohio State)", value: "1,500" }, { name: "A", about: "QB, Mike (Texas)", value: "900" }] }]);
});

it("accepts common spellings, finding stats only some players have", () => {
  const l = build([p("A", 10, { passYards: 1, passTDs: 2, rushYards: 3, rushTouchdowns: 4, recYards: 5, receivingTD: 6 }), p("B", 10, { defenseTotalTackles: 7, defenseSacks: 1.5, defenseInterceptions: 8 })]).leaders!;
  expect(l.boards.map((b) => [b.board, b.players[0].value])).toEqual(BOARDS.map((b, i) => [b, ["1", "2", "3", "4", "5", "6", "7", "1.5", "8"][i]]));
});

it("leaves out a stat it doesn't recognise, never guesses, and tells only the commissioner", () => {
  const stats = [p("A", 10, { passYards: 1, interceptions: 12, rushYardsAfterContact: 50 })];
  expect(build(stats).leaders).toMatchObject({ boards: [{ board: "Passing yards" }], note: null });
  expect(build(stats, "commissioner").leaders!.note).toContain("Stat names sent: interceptions, passYards, rushYardsAfterContact");
});

it("shows the Heisman race with whose player it is and how he moved", () => {
  const race = build(null, "player", [h(2, 55, { team_name: "Georgia", movement: -1 }), h(1, 10, { movement: 2 }), h(3, 10, { new: true })]).heisman!;
  expect(race.players.map((x) => [x.name, x.about, x.user, x.trend])).toEqual([
    ["P1", "QB, JR, Mike (Texas)", true, "Up 2"], ["P2", "QB, JR, Georgia", false, "Down 1"], ["P3", "QB, JR, Mike (Texas)", true, "New"],
  ]);
});

it("keeps not collected yet apart from nothing to show", () => {
  expect(build(null)).toEqual({ heisman: null, leaders: null });
  expect(build([], "commissioner", [])).toMatchObject({ heisman: { players: [] }, leaders: { boards: [], note: null } });
});

it("the made-up league fills every board", () => {
  const info = buildPlayers(rec, demoPlayers(), "player");
  expect(info.leaders!.boards.map((b) => b.players.length)).toEqual(BOARDS.map(() => 8));
  expect(info.heisman!.players).toHaveLength(4);
});

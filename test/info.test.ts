import { expect, it } from "vitest";
import { demoLeagueData, demoSnapshot } from "../src/core/demo.ts";
import { buildInfo, type LeagueData, type SeasonGame } from "../src/core/info.ts";
import { act, newRecord } from "../src/core/league.ts";
import type { Member, Snapshot } from "../src/core/types.ts";

const m = (id: string, over: Partial<Member> = {}): Member => ({ id, name: id.toUpperCase(), team: `${id} U`, ready: false, autopilot: false, tracker: false, ...over });
const side = (id: string, score = 0) => ({ team: `${id} U`, memberId: id === "cpu" ? null : id, score });
const g = (week: number, away: [string, number], home: [string, number], played = true): SeasonGame => ({ week, label: `Week ${week}`, away: side(...away), home: side(...home), played });
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  leagueName: "L", syncedAt: 1, syncEveryMs: 1, syncFailed: false, members: [m("a"), m("b"), m("c"), m("t", { tracker: true })],
  week: { id: "2", label: "Week 2", games: [] },
  nextWeek: { id: "3", label: "Week 3", games: [g(3, ["cpu", 0], ["t", 0], false), g(3, ["a", 0], ["b", 0], false)] }, ...over,
});
const row = (memberId: string, wins: number, losses: number, rank = 0) => ({ memberId, wins, losses, rank, record: `${wins}-${losses}`, confRecord: "0-0", conference: "SEC" });
const data = (over: Partial<LeagueData> = {}): LeagueData => ({
  season: 2038, standings: [row("a", 1, 1, 30), row("t", 9, 0), row("b", 2, 0, 9), row("c", 2, 0, 4), row("gone", 5, 0)],
  seasons: [
    { season: 2038, games: [{ ...g(2, ["a", 0], ["cpu", 0], false), current: true }, g(1, ["a", 10], ["b", 20])] },
    { season: 2037, games: [g(5, ["b", 3], ["a", 31]), g(6, ["a", 7], ["b", 14]), g(7, ["a", 50], ["gone", 0])] },
  ], ...over,
});

it("orders standings and shows only Top 25 ranks", () => {
  expect(buildInfo(newRecord(snap()), data()).standings.map((s) => [s.name, s.record, s.rank])).toEqual([["C", "2-0", 4], ["B", "2-0", 9], ["A", "1-1", null]]);
});

it("counts head-to-head across seasons, leader first, newest game first", () => {
  const info = buildInfo(newRecord(snap()), data());
  expect(info.since).toBe(2037);
  expect(info.rivalries).toEqual([{ a: "B", b: "A", aWins: 2, bWins: 1, games: ["2038: B 20, A 10", "2037: B 14, A 7", "2037: A 31, B 3"] }]);
});

it("lists next week with user games marked and byes named, without the tracker", () => {
  expect(buildInfo(newRecord(snap()), data()).next).toEqual({ label: "Week 3", games: [{ away: "A (a U)", home: "B (b U)", users: true }], byes: ["C"] });
});

it("has no next week once the commissioner has started it", () => {
  const rec = act(newRecord(snap()), { type: "advance", weekKey: "2" }, "commissioner", 1);
  expect(buildInfo(rec, data()).next).toBeNull();
});

it("shows a season in order, using the member list for a result the schedule lacks", () => {
  const rec = newRecord(snap({ members: [m("a", { result: "W 35-7" })] }));
  const d = data();
  d.seasons[0].games.forEach((x) => { x.box = `2038-${x.week}`; });
  expect(buildInfo(rec, d).schedules.a).toEqual([
    { label: "Week 1", opponent: "at b U", result: "L 10-20", box: "2038-1" }, { label: "Week 2", opponent: "at cpu U", result: "W 35-7", box: null },
  ]);
});

it("the made-up league fills every section", () => {
  const rec = newRecord(demoSnapshot(1e12));
  const info = buildInfo(rec, demoLeagueData(rec));
  expect(info.standings).toHaveLength(8);
  expect(info.rivalries.length).toBeGreaterThan(3);
  expect(info.next!.games.some((x) => x.users)).toBe(true);
});

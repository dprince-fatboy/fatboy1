import { expect, it } from "vitest";
import type { LeagueData, SeasonGame } from "../src/core/info.ts";
import { powerRankings, seasonStory } from "../src/core/power.ts";
import type { Member } from "../src/core/types.ts";

const m = (id: string): Member => ({ id, name: id.toUpperCase(), team: `${id} U`, ready: false, autopilot: false, tracker: false });
type S = [id: string, score: number, rank?: number];
const side = ([id, score, rank]: S) => ({ team: `${id} U`, memberId: id.startsWith("cpu") ? null : id, score, ...(rank && { rank }) });
const g = (week: number, away: S, home: S, over: Partial<SeasonGame> = {}): SeasonGame => ({ week, label: `Week ${week}`, away: side(away), home: side(home), played: true, ...over });
const power = (games: SeasonGame[], ids = ["a", "b", "c"]) =>
  powerRankings(ids.map(m), { season: 2038, standings: [], seasons: [{ season: 2037, games: [g(1, ["c", 99], ["cpu", 0])] }, { season: 2038, games }] } as LeagueData);

it("rewards beating better teams when records and margins match", () => {
  const p = power([g(1, ["a", 30], ["cpu", 20]), g(1, ["cpu", 20, 2], ["b", 30])])!;
  expect(p.rows.map((r) => r.name)).toEqual(["B", "A"]);
  expect(p.rows[0].why).toBe("1-0, winning by 10 a game. Best win: #2 cpu U 30-20");
});

it("costs less to lose to a great team, and caps blowouts", () => {
  expect(power([g(1, ["a", 10], ["cpu", 20]), g(1, ["b", 10], ["cpu", 20, 1])])!.rows.map((r) => r.name)).toEqual(["B", "A"]);
  const [x, y] = power([g(1, ["a", 90], ["cpu", 0]), g(1, ["b", 28], ["cpu", 0])])!.rows;
  expect(x.score).toBe(y.score);
});

it("ignores the week being played, and shows movement since the week before", () => {
  const p = power([
    g(1, ["a", 30], ["cpu", 0]), g(1, ["b", 10], ["cpu", 3]), g(2, ["a", 0], ["b", 40]),
    g(3, ["a", 70], ["cpu", 0], { current: true }), g(3, ["b", 0], ["cpu", 0], { played: false }),
  ])!;
  expect(p.through).toBe("Week 2");
  expect(p.rows.map((r) => [r.name, r.moved])).toEqual([["B", 1], ["A", -1]]);
  expect(p.rows[0].why).toContain("Best win: A (a U) 40-0");
});

it("waits for a finished week, and keeps scores between 0 and 100", () => {
  expect(power([g(1, ["a", 7], ["cpu", 0], { current: true })])).toBeNull();
  expect(power([])).toBeNull();
  const p = power([g(1, ["a", 99], ["cpu", 0, 1]), g(1, ["b", 0], ["cpu", 99])])!;
  expect(p.rows.map((r) => [r.score, r.moved])).toEqual([[100, null], [2, null]]);
});

it("tells the season week by week", () => {
  const games = [
    g(1, ["a", 30], ["cpu", 0]), g(1, ["b", 10], ["cpu", 3]), g(2, ["a", 0], ["b", 40]), g(2, ["c", 0], ["cpu", 30]),
    g(3, ["a", 70], ["cpu", 0], { current: true }),
  ];
  const story = (list: SeasonGame[]) => seasonStory(["a", "b", "c"].map(m), { season: 2038, standings: [], seasons: [{ season: 2038, games: list }] } as LeagueData);
  expect(story(games)).toEqual({
    weeks: ["Week 1", "Week 2"],
    lines: [{ id: "b", name: "B", places: [2, 1] }, { id: "a", name: "A", places: [1, 2] }, { id: "c", name: "C", places: [null, 3] }],
    moments: ["Most weeks at No. 1: B and A, 1", "Biggest climb: B, 2nd to 1st after Week 2", "Biggest fall: A, 1st to 2nd after Week 2"],
  });
  expect(story(games.slice(0, 2))).toBeNull();
});

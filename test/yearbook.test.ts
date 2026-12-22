import { expect, it } from "vitest";
import type { LeagueData, SeasonGame } from "../src/core/info.ts";
import { newRecord } from "../src/core/league.ts";
import type { Member, Snapshot } from "../src/core/types.ts";
import { buildYearbook, yearbookSeasons, type SeasonNotes } from "../src/core/yearbook.ts";

const m = (id: string, over: Partial<Member> = {}): Member => ({ id, name: id.toUpperCase(), team: `${id} new`, ready: false, autopilot: false, tracker: false, ...over });
const rec = newRecord({
  leagueName: "L", syncedAt: 1, syncEveryMs: 1, syncFailed: false, members: [m("a"), m("b"), m("c"), m("t", { tracker: true })],
  week: { id: "w3", label: "Week 3", games: [] }, nextWeek: null, lastWeek: null,
} satisfies Snapshot);
type S = [id: string, score: number, rank?: number];
const g = (week: number, away: S, home: S, over: Partial<SeasonGame> = {}): SeasonGame => {
  const side = ([s, score, rank]: S) => ({ team: `${s} U`, memberId: s.startsWith("cpu") ? null : s, score, ...(rank && { rank }) });
  return { week, label: `Week ${week}`, away: side(away), home: side(home), played: true, box: `2038-${week}`, ...over };
};
const data: LeagueData = {
  season: 2038, standings: [], seasons: [
    { season: 2038, games: [
      g(1, ["a", 35, 20], ["cpu", 14, 2]), g(1, ["cpu", 45], ["b", 3]), g(2, ["a", 21], ["b", 20]),
      g(3, ["a", 70], ["cpu", 0], { current: true }), g(3, ["b", 0], ["cpu", 0], { played: false }),
    ] },
    { season: 2037, games: [g(1, ["b", 10], ["cpu", 7], { label: "wk 1" }), g(16, ["b", 30], ["cpu", 27], { label: "Rose Bowl" }), g(16, ["a", 3], ["cpu", 9], { label: "Sun Bowl" })] },
    { season: 2036, games: [g(1, ["b", 0], ["cpu", 0], { played: false })] },
  ],
};
const notes: SeasonNotes = {
  tops: [{ box: "2038-2", lines: ["Top passer: Q (A), 300 yards"] }],
  winners: [{ week: 1, label: "Week 1", award: "Defensive Player of the Week", conference: "SEC", name: "D", position: "CB", team: "a U", memberId: "a", game: "", line: "" }],
};
const history = { items: [{ kind: "national" as const, season: 2037, title: "", team: { name: "b U", user: "B" }, winner: null, opponent: null, score: "30-27" }] };

it("covers finished weeks of the season being played", () => {
  const y = buildYearbook(rec, data, history, notes, 2038)!;
  expect(y).toMatchObject({ status: "Through Week 2", over: false, honors: { champion: null }, winners: ["Week 1: D, CB, A (a U). SEC Defensive Player of the Week"] });
  expect(y.records.map((r) => `${r.title}: ${r.text}`)).toEqual([
    "Biggest upset: A (#20 a U) beat #2 cpu U 35-14, Week 1", "Biggest win: A (#20 a U) beat #2 cpu U 35-14, Week 1",
    "Toughest loss: B (b U) lost to cpu U 45-3, Week 1", "Closest game: A (a U) beat B (b U) 21-20, Week 2",
    "Highest scoring game: A (#20 a U) beat #2 cpu U 35-14, Week 1", "Longest win streak: A, 2 in a row",
    "Best offense: A (a U), 28 points a game", "Best defense: A (a U), 17 points allowed a game",
  ]);
  expect(y.users.map((u) => [u.name, u.record])).toEqual([["A", "2-0"], ["B", "0-2"]]);
  expect(y.users[1].games).toEqual([{ label: "Week 1", text: "L 3-45 vs cpu U" }, { label: "Week 2", text: "L 20-21 vs A (a U)" }]);
  expect(y.meetings).toEqual(["A (a U) beat B (b U) 21-20, Week 2"]);
  expect(y.weeks[1]).toEqual({ label: "Week 2", lines: ["Users went 1-1", "Biggest win: A (a U) beat B (b U) 21-20", "Top passer: Q (A), 300 yards"] });
});

it("rebuilds a past season, with that season's teams", () => {
  const y = buildYearbook(rec, data, history, {}, 2037)!;
  expect(y).toMatchObject({ status: "Final", over: true, honors: { champion: "B (b U)" }, leaders: [], winners: [] });
  expect(y.power!.rows[0]).toMatchObject({ name: "B", team: "b U" });
  expect(y.weeks.map((w) => w.label)).toEqual(["Week 1", "Bowls"]);
  expect(buildYearbook(rec, data, null, {}, 2037)!.honors).toBeNull();
});

it("offers only seasons that have been played", () => {
  expect(yearbookSeasons(data)).toEqual([2038, 2037]);
  expect(buildYearbook(rec, data, history, {}, 2036)).toBeNull();
  expect(buildYearbook(rec, data, history, {}, NaN)).toBeNull();
});

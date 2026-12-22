import { expect, it } from "vitest";
import { playoffPicture, type TeamRow } from "../src/core/playoff.ts";
import type { Member } from "../src/core/types.ts";

const m = (id: string): Member => ({ id, name: id.toUpperCase(), team: id, ready: false, autopilot: false, tracker: false });
const CONFS = ["SEC", "Big Ten", "Big 12", "ACC"];
/** #1 to #25, sharing out the power conferences, all 8-1 and 4-1 in conference unless changed. */
const league = (change: Record<number, Partial<TeamRow>> = {}): TeamRow[] =>
  Array.from({ length: 25 }, (_, i) => ({
    team: `T${i + 1}`, memberId: null, conference: CONFS[i % 4], rank: i + 1, wins: 8, losses: 1, confWins: i < 4 ? 5 : 4, confLosses: i < 4 ? 0 : 1, ...change[i + 1],
  }));
const small: TeamRow = { team: "Boise State", memberId: null, conference: "Mountain West", rank: 0, wins: 8, losses: 1, confWins: 5, confLosses: 0 };
const seeds = (teams: TeamRow[]) => playoffPicture([], teams)!.field.map((f) => f.name);

it("puts an unranked small-conference team in the last seed, over #12", () => {
  expect(seeds([...league(), small])).toEqual([...Array.from({ length: 11 }, (_, i) => `T${i + 1}`), "Boise State"]);
});

it("lets in a conference leader from outside the top 12, seeded by ranking", () => {
  const s = seeds([...league({ 1: { confWins: 4, confLosses: 1 }, 17: { confWins: 6, confLosses: 0 } }), small]);
  expect(s.slice(9)).toEqual(["T10", "T17", "Boise State"]);
  expect(s).toContain("T1");
});

it("gives Notre Dame a spot only in the top 12", () => {
  const irish = (rank: number) => seeds([...league({ [rank]: { team: "Notre Dame", conference: "Independents" } }), small]);
  expect(irish(12)).toContain("Notre Dame");
  expect(irish(12)).not.toContain("T11");
  expect(irish(13)).not.toContain("Notre Dame");
});

it("pairs the first round and tells users where they stand", () => {
  const p = playoffPicture([m("a"), m("b"), m("c"), m("d")], [...league({ 2: { memberId: "a" }, 11: { memberId: "b" }, 12: { memberId: "c" }, 24: { memberId: "d" } }), small])!;
  expect(p.games).toEqual(["#12 Boise State at #5 T5", "#11 B (T11) at #6 T6", "#10 T10 at #7 T7", "#9 T9 at #8 T8"]);
  expect(p.users.map((u) => [u.name, u.status, u.seed])).toEqual([["A", "in", 2], ["B", "in", 11], ["C", "bubble", null], ["D", "out", null]]);
  expect(p.users.map((u) => u.about)).toEqual([
    "Ranked #2, 8-1, leads the Big Ten. First-round bye", "Ranked #11, 8-1, at large, one of the last two in. Plays at T6",
    "Ranked #12, 8-1. 1st team out. Winning the ACC gets them in.", "Ranked #24, 8-1. Winning the ACC gets them in.",
  ]);
});

it("doesn't offer a losing team a way in", () => {
  const poor: TeamRow = { team: "Oregon", memberId: "a", conference: "Big Ten", rank: 0, wins: 1, losses: 7, confWins: 0, confLosses: 5 };
  expect(playoffPicture([m("a")], [...league(), small, poor])!.users[0].about).toBe("Not ranked, 1-7.");
});

it("waits for games and rankings", () => {
  expect(playoffPicture([], [])).toBeNull();
  expect(playoffPicture([], league().map((t) => ({ ...t, wins: 0, losses: 0 })))).toBeNull();
  expect(playoffPicture([], league().map((t) => ({ ...t, rank: 0 })))).toBeNull();
});

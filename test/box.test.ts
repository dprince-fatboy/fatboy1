import { expect, it } from "vitest";
import { readBox } from "../src/core/box.ts";
import { demoBox, demoLeagueData, demoSnapshot } from "../src/core/demo.ts";
import { newRecord } from "../src/core/league.ts";

// The team numbers and field names are from a real game; most zero stats are left out.
const real = () => ({
  Success: true, Message: "", Game: 828899569,
  Home: { Name: "Florida State", Abbrev: "FSU", Score: 35, Quarters: [7, 7, 14, 7, 0], Rank: 36, Stats: { completions: 16, fourthDownConversions: 2, fourthDowns: 2, interceptions: 1, offFirstdown: 17, offPassYards: 158, offRushYards: 77, offYardsGained: 235, offYardsPerPlay: 4.7959185, passAttempts: 22, penalties: 1, penaltyYards: 15, possessionSeconds: 751, rushes: 27, thirdDownConversions: 5, thirdDowns: 9, totalYardsGained: 285, turnovers: 1 } },
  Away: { Name: "Miami", Abbrev: "MIA", Score: 7, Quarters: [0, 7, 0, 0, 0], Rank: 23, Stats: { completions: 10, fourthDownConversions: 0, fourthDowns: 0, interceptions: 2, offFirstdown: 7, offPassYards: 135, offRushYards: 20, offYardsGained: 155, offYardsPerPlay: 4.84375, passAttempts: 15, penalties: 0, penaltyYards: 0, possessionSeconds: 449, rushes: 17, thirdDownConversions: 3, thirdDowns: 7, totalYardsGained: 236, turnovers: 3 } },
  Players: [
    { Key: 1, Name: "K.Searles", Team: 2, TeamAbbrev: "FSU", Position: 19, Stats: { kickFieldGoalAttempts: 0, kickFieldGoalsMade: 0, kickXPAttempts: 5, kickXPMade: 5, defenseTotalTackles: 0, passAttempts: 0 } },
    { Key: 2, Name: "J.Pryor", Team: 2, TeamAbbrev: "FSU", Position: 10, Stats: { defenseTotalTackles: 0, passAttempts: 0 } },
    { Key: 3, Name: "T.Durbin", Team: 2, TeamAbbrev: "FSU", Position: 13, Stats: { defenseTacklesForLoss: 1, defenseTotalTackles: 2, defenseSacks: 0 } },
    { Key: 4, Name: "A.Kearns", Team: 2, TeamAbbrev: "FSU", Position: 17, Stats: { defenseTacklesForLoss: 1, defenseTotalTackles: 5, defenseSacks: 0.5, defenseFumbleForced: 1 } },
  ],
  Positions: ["QB", "HB", "FB", "WR", "TE"],
});

it("reads a real box score", () => {
  const b = readBox(real(), { away: null, home: "Mike" });
  expect(b.home).toEqual({ team: "Florida State", user: "Mike", rank: null, score: 35, quarters: [7, 7, 14, 7] });
  expect(b.away).toMatchObject({ rank: 23, user: null, quarters: [0, 7, 0, 0] });
  expect(Object.fromEntries(b.teamStats.map((r) => [r.label, [r.away, r.home]]))).toEqual({
    "Total yards": ["155", "235"], "Passing yards": ["135", "158"], Completions: ["10/15", "16/22"], "Rushing yards": ["20", "77"], Rushes: ["17", "27"],
    "Yards per play": ["4.8", "4.8"], "First downs": ["7", "17"], "Third downs": ["3/7", "5/9"], "Fourth downs": ["0/0", "2/2"], Turnovers: ["3", "1"],
    Penalties: ["0 for 0", "1 for 15"], Possession: ["7:29", "12:31"],
  });
});

it("lists only players who did something, best first", () => {
  expect(readBox(real(), { away: null, home: null }).sections).toEqual([
    { title: "Defense", columns: ["Tkl", "TFL", "Sack", "INT"], rows: [{ name: "A.Kearns", about: "FSU. 1 forced fumble", values: ["5", "1", "0.5", "0"] }, { name: "T.Durbin", about: "FSU", values: ["2", "1", "0", "0"] }] },
    { title: "Kicking", columns: ["FG", "XP"], rows: [{ name: "K.Searles", about: "FSU", values: ["0/0", "5/5"] }] },
  ]);
});

it("shows overtime only when there was one", () => {
  const raw = real();
  raw.Home.Quarters[4] = 3;
  const b = readBox(raw, { away: null, home: null });
  expect([b.home.quarters.length, b.away.quarters.length]).toEqual([5, 5]);
});

it("leaves out what wasn't sent, and refuses a layout it doesn't know", () => {
  const raw = real() as any;
  delete raw.Away.Stats.turnovers;
  delete raw.Players;
  const b = readBox(raw, { away: null, home: null });
  expect(b.teamStats.some((r) => r.label === "Turnovers")).toBe(false);
  expect(b.sections).toEqual([]);
  for (const bad of [null, {}, { Home: {} }]) expect(() => readBox(bad, { away: null, home: null })).toThrow("layout");
});

it("every made-up game has a box score that adds up", () => {
  const rec = newRecord(demoSnapshot(1e12));
  const games = demoLeagueData(rec).seasons.flatMap((s) => s.games).filter((g) => g.played);
  expect(new Set(games.map((g) => g.box)).size).toBe(games.length);
  for (const g of games) {
    const b = demoBox(rec, g.box!)!;
    for (const [side, t] of [[g.home, b.home], [g.away, b.away]] as const) {
      expect(t.score).toBe(side.score);
      expect(t.quarters.reduce((x, y) => x + y)).toBe(side.score);
      expect(Math.min(...t.quarters)).toBeGreaterThanOrEqual(0);
    }
  }
});

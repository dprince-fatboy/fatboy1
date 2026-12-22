import { expect, it } from "vitest";
import { ingest, newRecord } from "../src/core/league.ts";
import { planPost, recapDue } from "../src/core/posts.ts";
import { planRecap, RECAP_WAIT_MS, recapLines, topPlayers } from "../src/core/recap.ts";
import type { Game, Member, Snapshot, Week } from "../src/core/types.ts";

const T = 1_800_000_000_000;
const m = (id: string, over: Partial<Member> = {}): Member => ({ id, name: id.toUpperCase(), team: `${id} U`, ready: false, autopilot: false, tracker: false, ...over });
const g = (away: [string, number, number?], home: [string, number, number?], over: Partial<Game> = {}): Game => {
  const side = ([s, score, rank]: [string, number, number?]) => ({ team: `${s} U`, memberId: s.startsWith("cpu") ? null : s, score, ...(rank && { rank }) });
  return { away: side(away), home: side(home), played: true, box: "2038-1", ...over };
};
const week = (n: number, games: Game[]): Week => ({ id: `w${n}`, label: `Week ${n}`, games });
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  leagueName: "L", syncedAt: T, syncEveryMs: 1, syncFailed: false, members: [m("a"), m("b"), m("c"), m("d"), m("t", { tracker: true })],
  week: week(6, []), nextWeek: null, lastWeek: null, ...over,
});
const lines = (games: Game[]) => recapLines(newRecord(snap()), games, [], (s) => s);

it("picks a different game for each line", () => {
  expect(lines([
    g(["a", 71], ["cpu", 34]), g(["cpu", 45], ["b", 10]), g(["c", 24, 20], ["cpu", 21, 3]), g(["cpu", 13], ["d", 14]), g(["t", 99], ["cpu", 0]),
  ])).toEqual([
    "Users went 3-1", "Biggest upset: C (#20 c U) beat #3 cpu U 24-21", "Biggest win: A (a U) beat cpu U 71-34",
    "Toughest loss: B (b U) lost to cpu U 45-10", "Closest game: D (d U) beat cpu U 14-13",
  ]);
});

it("counts a user vs. user game both ways and says it once", () => {
  expect(lines([g(["a", 20], ["b", 17])])).toEqual(["Users went 1-1", "Biggest win: A (a U) beat B (b U) 20-17"]);
  expect(lines([g(["a", 0], ["b", 0], { played: false })])).toEqual([]);
});

it("finds top players on users' teams only", () => {
  const p = (Name: string, Team: number, Stats: object) => ({ Name, Team, Stats });
  const users = new Map([[1, "a"]]);
  expect(topPlayers([
    { users, raw: { Players: [p("Q", 1, { passYards: 300, passTD: 2, rushYards: 5 }), p("CPU", 9, { passYards: 500 }), p("R", 1, { rushYards: 90, rushTD: 0 })] } },
    { users, raw: undefined }, { users, raw: { Players: "odd" } },
  ])).toEqual([{ stat: "Top passer", name: "Q", memberId: "a", line: "300 yards, 2 TD" }, { stat: "Top rusher", name: "R", memberId: "a", line: "90 yards" }]);
});

it("sends one recap after the advance, waiting a while for box scores", () => {
  const rec = newRecord(snap());
  const state = planPost(rec, undefined, T).state;
  const moved = (over: Partial<Game> = {}) => ingest(rec, snap({ syncedAt: T + 1, week: week(7, [g(["a", 0], ["b", 0], { played: false })]), lastWeek: week(6, [g(["a", 71], ["cpu", 34], over)]) }));
  const first = planPost(moved({ box: undefined }), state, T);
  expect(first.text).not.toContain("recap");
  expect(recapDue(moved({ box: undefined }), first.state, T + 1)).toBeNull();
  expect(recapDue(moved({ box: undefined }), first.state, T + RECAP_WAIT_MS)).not.toBeNull();
  const second = planPost(moved(), first.state, T + 1, [{ stat: "Top passer", name: "Q_B", memberId: "a", line: "300 yards" }]);
  expect(second.text).toBe("**Week 6 recap**\nUsers went 1-0\nBiggest win: A (a U) beat cpu U 71-34\nTop passer: Q\\_B (A), 300 yards");
  expect(planPost(moved(), second.state, T + 2).text).toBeNull();
});

it("adds power rankings to the recap, but not ones for an older week", () => {
  const rec = newRecord(snap());
  const moved = ingest(rec, snap({ syncedAt: T + 1, week: week(7, []), lastWeek: week(6, [g(["a", 71], ["cpu", 34])]) }));
  const state = planPost(moved, planPost(rec, undefined, T).state, T).state;
  const row = (name: string, score: number, move: number | null) => ({ id: name, name, team: "T", score, moved: move, why: "" });
  const text = (through: string, rows = [row("A_1", 88, 2), row("B", 60, -1), row("C", 50, 0), row("D", 9, null)]) => planPost(moved, state, T + 1, [], { through, rows }).text!;
  expect(text("Week 6").split("\n\n")[1]).toBe("**Power rankings**\n1. A\\_1 (T), 88, up 2\n2. B (T), 60, down 1\n3. C (T), 50\n4. D (T), 9");
  expect(text("Week 5")).not.toContain("Power");
  expect(text("Week 6", Array.from({ length: 14 }, () => row("X", 1, 0)))).toMatch(/12\. X.*\nThe other 2 are on the League tab\.$/);
});

it("keeps the page's recap up until the next one is ready", () => {
  const game = (box?: string) => g(["a", 71], ["cpu", 34], { box });
  const rec = newRecord(snap({ lastWeek: week(5, [game()]) }));
  const first = planRecap(rec, undefined, T);
  // Already over when this started: shown without waiting, and marked as old news.
  expect(first.due?.label).toBe("Week 5");
  expect(first.state.pending).toMatchObject({ label: "Week 5", old: true });
  const shown = { label: "Week 5", lines: ["x"] };
  const made = { ...first.state, pending: null, shown };
  expect(planRecap(rec, made, T + 1)).toEqual({ due: null, state: made });

  const later = (box?: string) => newRecord(snap({ week: week(7, []), lastWeek: { ...week(6, [game(box)]), label: "" } }));
  const wait = planRecap(later(), made, T);
  expect(wait).toMatchObject({ due: null, state: { shown, pending: { label: "Week 6", old: false } } });
  expect(planRecap(later(), wait.state, T + RECAP_WAIT_MS).due).not.toBeNull();
  expect(planRecap(later("1-1"), wait.state, T + 1).due).not.toBeNull();
});

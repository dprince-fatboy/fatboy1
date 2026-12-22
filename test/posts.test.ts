import { expect, it } from "vitest";
import { act, ingest, newRecord } from "../src/core/league.ts";
import { planPost, REMIND_MS, type PostState } from "../src/core/posts.ts";
import type { Game, LeagueRecord, Member, Snapshot, Week } from "../src/core/types.ts";

const T = 1_800_000_000_000;
const m = (id: string, over: Partial<Member> = {}): Member => ({ id, name: id.toUpperCase(), team: `${id} U`, ready: false, autopilot: false, tracker: false, ...over });
const g = (away: string, home: string, score?: [number, number]): Game => {
  const side = (s: string, n = 0) => ({ team: `${s} U`, memberId: s.startsWith("cpu") ? null : s, score: n });
  return { away: side(away, score?.[0]), home: side(home, score?.[1]), played: !!score };
};
const week = (n: number, games: Game[], over: Partial<Week> = {}): Week => ({ id: `w${n}`, label: `Week ${n}`, games, ...over });
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  leagueName: "L", syncedAt: T, syncEveryMs: 1, syncFailed: false, members: [m("a"), m("b"), m("c"), m("t", { tracker: true })],
  week: week(6, [g("a", "b"), g("c", "cpu")]), nextWeek: week(7, [g("a", "cpu"), g("t", "cpu2"), g("c", "b")]), lastWeek: null, ...over,
});
const start = (rec: LeagueRecord) => planPost(rec, undefined, T).state;
/** Runs one plan after another, returning each message. */
const run = (state: PostState, ...recs: LeagueRecord[]) => recs.map((rec) => { const p = planPost(rec, state, T); state = p.state; return p.text; });

it("starts with a hello and doesn't repeat old scores", () => {
  const rec = newRecord(snap({ week: week(6, [g("a", "b", [3, 10]), g("c", "cpu")]) }));
  const first = planPost(rec, undefined, T);
  expect(first.text).toContain("connected");
  expect(run(first.state, rec)).toEqual([null]);
});

it("posts each final once, whichever list knows it first", () => {
  const rec = newRecord(snap());
  const members = [m("a"), m("b"), m("c", { result: "L 7-20" }), m("t", { tracker: true, result: "W 9-0" })];
  const both = snap({ members, week: week(6, [g("a", "b", [3, 10]), g("c", "cpu")]) });
  const later = snap({ members, week: week(6, [g("a", "b", [3, 10]), g("c", "cpu", [7, 20])]) });
  expect(run(start(rec), rec, newRecord(both), newRecord(later))).toEqual([
    null, "**Week 6 final**\nB (b U) beat A (a U) 10-3\nC (c U) lost to cpu U 7-20", null,
  ]);
});

it("announces a week once, whether the commissioner or the game started it", () => {
  const rec = newRecord(snap());
  const text = "**Week 7 has started**\nC (c U) at B (b U)";
  const moved = snap({ syncedAt: T + 1, week: week(7, snap().nextWeek!.games), nextWeek: null });
  expect(run(start(rec), ingest(rec, moved))).toEqual([text]);
  const byHand = act(rec, { type: "advance", weekKey: "w6" }, "commissioner", T);
  // Undone and started again: still only one post.
  expect(run(start(rec), byHand, rec, byHand, ingest(byHand, moved))).toEqual([text, null, null, null]);
});

it("includes scores that only arrived with the advance", () => {
  const rec = newRecord(snap());
  const half = newRecord(snap({ week: week(6, [g("a", "b", [3, 10]), g("c", "cpu")]) }));
  const moved = snap({ syncedAt: T + 1, week: week(7, [g("a", "cpu")]), nextWeek: null, lastWeek: week(6, [g("a", "b", [3, 10]), g("c", "cpu", [21, 20])]) });
  expect(run(start(rec), half, ingest(half, moved))[1]).toBe("**Week 6 finals**\nC (c U) beat cpu U 21-20\n\n**Week 7 has started**\nNo user vs. user games.\nBye: B, C");
});

it("reminds once, three hours ahead, and only if someone is holding things up", () => {
  const deadline = T + REMIND_MS;
  const rec = { ...newRecord(snap()), deadline };
  const state = start(rec);
  expect(planPost(rec, state, T - 1).text).toBeNull();
  const p = planPost(rec, state, T);
  expect(p.text).toBe(`**Advance <t:${deadline / 1000}:R>**\nWeek 6: still waiting on A, B and C to play.\nLast update from the game: <t:${T / 1000}:R>`);
  expect(planPost(rec, p.state, T + 1).text).toBeNull();
  expect(planPost({ ...rec, deadline: deadline + 60_000 }, p.state, T + 60_000).text).toContain("Advance");
  expect(planPost(rec, state, deadline).text).toBeNull();
  const ready = snap({ members: ["a", "b", "c"].map((x) => m(x, { ready: true })) });
  expect(planPost({ ...newRecord(ready), deadline }, state, T).text).toBeNull();
});

it("handles weeks without games or with unknown matchups, and odd gamertags", () => {
  const rec = newRecord(snap());
  const to = (w: Week, members?: Member[]) => run(start(rec), ingest(rec, snap({ syncedAt: T + 1, week: w, nextWeek: null, ...(members && { members }) })))[0];
  expect(to(week(7, [], { label: "Signing Day", noGames: true }))).toBe("**Signing Day has started**\nNo games. Just ready up.");
  expect(to(week(7, [], { gamesUnknown: true }))).toBe("**Week 7 has started**\nCheck the game for matchups.");
  expect(to(week(7, [g("a", "b")]), [m("a", { name: "x_*Y*_" }), m("b")])).toContain("x\\_\\*Y\\*\\_ (a U) at B");
});

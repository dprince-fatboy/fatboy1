import { expect, it } from "vitest";
import { planAlerts, type AlertState } from "../src/core/alerts.ts";
import { act, ingest, newRecord } from "../src/core/league.ts";
import type { Game, LeagueRecord, Member, Snapshot, Week } from "../src/core/types.ts";

const T = 1_800_000_000_000, H = 3_600_000;
const m = (id: string, over: Partial<Member> = {}): Member => ({ id, name: id.toUpperCase(), team: `${id} U`, ready: false, autopilot: false, tracker: false, ...over });
const side = (id: string) => ({ team: `${id} U`, memberId: id.startsWith("cpu") ? null : id, score: 0 });
const g = (away: string, home: string, played = false): Game => ({ away: side(away), home: side(home), played });
const week = (n: number, games: Game[], over: Partial<Week> = {}): Week => ({ id: `w${n}`, label: `Week ${n}`, games, ...over });
const GAMES = [g("a", "b"), g("cpu", "c")];
/** a plays b, c plays the computer, d has a bye. */
const snap = (done: string[], ready: string[], over: Partial<Snapshot> = {}): Snapshot => ({
  leagueName: "L", syncedAt: T, syncEveryMs: 1, syncFailed: false,
  members: [...["a", "b", "c", "d"].map((x) => m(x, { ready: ready.includes(x) })), m("t", { tracker: true })],
  week: week(6, GAMES.map((x) => ({ ...x, played: [x.away.memberId, x.home.memberId].some((i) => i && done.includes(i)) }))), nextWeek: week(7, [g("c", "d"), g("a", "cpu")]), ...over,
});
const base = planAlerts(newRecord(snap([], [])), undefined, T).state;
const plan = (rec: LeagueRecord, state: AlertState = base, now = T) => {
  const p = planAlerts(rec, state, now);
  return { state: p.state, finals: p.alerts.filter((a) => a.kind === "final"), says: p.alerts.filter((a) => a.kind !== "final").map((a) => `${a.memberId} ${a.kind}: ${a.title}. ${a.body}`) };
};

it("only takes note the first time", () => {
  expect(planAlerts({ ...newRecord(snap(["a"], ["a", "b", "d"])), deadline: T + H }, undefined, T).alerts).toEqual([]);
});

it("tells the last one left, once", () => {
  const p = plan(newRecord(snap(["a"], ["a", "b", "d"])));
  expect(p.says).toEqual(["c last: You're the last one left to play. Everyone else is done with Week 6."]);
  expect(plan(newRecord(snap(["a"], ["a", "b", "d"])), p.state).says).toEqual([]);
});

it("tells both when the last game is between two users", () => {
  expect(plan(newRecord(snap(["c"], ["c", "d"]))).says).toEqual([
    "a last: Yours is the last game left. Everyone else is done with Week 6. You play B.", "b last: Yours is the last game left. Everyone else is done with Week 6. You play A.",
  ]);
});

it("tells the only one who hasn't readied up", () => {
  expect(plan(newRecord(snap(["a", "c"], ["a", "b", "c"]))).says).toEqual(["d last: Everyone's waiting on you. You're the only one who hasn't readied up for Week 6."]);
});

it("says when a user they still have to play is ready", () => {
  expect(plan(newRecord(snap([], ["b"]))).says).toEqual(["a opponent: B is ready. You two still have to play in Week 6."]);
});

it("announces a new week once, whether started by hand or by the game", () => {
  const rec = newRecord(snap([], []));
  const hand = plan(act(rec, { type: "advance", weekKey: "w6" }, "commissioner", T));
  expect(hand.says).toEqual([
    "a week: Week 7 has started. You play at cpu U.", "b week: Week 7 has started. You have a bye. Just ready up.",
    "c week: Week 7 has started. You play D, at d U.", "d week: Week 7 has started. You play C, against c U.",
  ]);
  const synced = ingest(rec, snap([], [], { syncedAt: T + 1, week: week(7, [g("c", "d"), g("a", "cpu")]), nextWeek: null }));
  expect(plan(synced, hand.state).says).toEqual([]);
  expect(plan(synced).says).toHaveLength(4);
});

it("warns before the advance, only people who aren't done", () => {
  const rec = { ...newRecord(snap(["c"], ["a"])), deadline: T + 4 * H };
  expect(plan(rec).says.filter((x) => x.includes("deadline"))).toEqual([]);
  const p = plan(rec, base, T + H);
  expect(p.says.filter((x) => x.includes("deadline"))).toEqual([
    "b deadline: The advance is in about 3 hours. You haven't played your Week 6 game.",
    "c deadline: The advance is in about 3 hours. You still need to ready up.", "d deadline: The advance is in about 3 hours. You still need to ready up.",
  ]);
  expect(plan(rec, p.state, T + 2 * H).says).toEqual([]);
  expect(plan({ ...rec, deadline: T + H }, p.state, T).says.filter((x) => x.includes("deadline"))[0]).toContain("60 minutes");
});

it("sends each final to everyone who wasn't in it, once", () => {
  const one = structuredClone(newRecord(snap(["c"], [])));
  one.snapshot.week.games[1].home.score = 28;
  const p = plan(one);
  expect(p.finals.map((a) => [a.memberId, a.title, a.body])).toEqual(["a", "b", "d"].map((id) => [id, "Week 6 final", "C (c U) beat cpu U 28-0"]));
  expect(plan(one, p.state).finals).toEqual([]);
  const both = newRecord(snap(["a", "c"], []));
  expect(plan(both, p.state).finals.map((a) => a.memberId)).toEqual(["c", "d"]);
  const all = plan(both).finals;
  expect(all.find((a) => a.memberId === "d")).toMatchObject({ title: "Week 6 finals", body: "B (b U) tied A (a U) 0-0\nC (c U) tied cpu U 0-0" });
  expect(new Set([...p.finals, ...plan(both, p.state).finals].filter((a) => a.memberId === "d").map((a) => a.tag)).size).toBe(2);
});

it("reports scores that came in with the advance, and not old ones to a phone setup that never followed scores", () => {
  const rec = newRecord(snap([], []));
  const next = ingest(rec, snap([], [], { syncedAt: T + 1, week: week(7, []), nextWeek: null, lastWeek: snap(["c"], []).week }));
  expect(plan(next).finals.map((a) => [a.memberId, a.title])).toEqual([["a", "Week 6 final"], ["b", "Week 6 final"], ["d", "Week 6 final"]]);
  const { scored: _, ...older } = base;
  const p = plan(newRecord(snap(["c"], [])), older);
  expect(p.finals).toEqual([]);
  expect(p.state.scored).toEqual(["c"]);
});

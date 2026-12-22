import { expect, it } from "vitest";
import type { Game, Member, Snapshot } from "../src/core/types.ts";
import { buildWaits, noteWaits, type WaitLog } from "../src/core/waits.ts";

const m = (id: string, over: Partial<Member> = {}): Member => ({ id, name: id.toUpperCase(), team: id, ready: false, autopilot: false, tracker: false, ...over });
const g = (away: string, home: string): Game => ({ away: { team: away, memberId: away === "cpu" ? null : away, score: 0 }, home: { team: home, memberId: home === "cpu" ? null : home, score: 0 }, played: false });
/** One update: `done` have a result. `d` has a bye, `x` is on autopilot. */
const snap = (week: number, at: number, done: string[], over: Partial<Snapshot> = {}): Snapshot => ({
  leagueName: "L", syncedAt: at, syncEveryMs: 10, syncFailed: false, nextWeek: null,
  members: [...["a", "b", "c", "d"].map((id) => m(id, { result: done.includes(id) ? "W 7-0" : null })), m("x", { autopilot: true }), m("t", { tracker: true })],
  week: { id: `w${week}`, label: `Week ${week}`, games: [g("a", "cpu"), g("cpu", "b"), g("c", "cpu"), g("x", "cpu"), g("t", "cpu")] }, ...over,
});
const run = (...all: Snapshot[]) => all.reduce<WaitLog | undefined>(noteWaits, undefined);
const show = (log: WaitLog | undefined) => {
  const w = buildWaits(snap(1, 0, []).members.filter((x) => !x.tracker), log)!;
  return [w.latest, ...w.rows.map((r) => `${r.name} ${r.last}/${r.of}`)];
};

it("counts the last to finish once everyone has, then keeps it after the advance", () => {
  expect(show(run(snap(1, 1, ["a"]), snap(1, 2, ["a", "b"])))).toEqual([null]);
  const done = run(snap(1, 1, ["a"]), snap(1, 2, ["a", "b"]), snap(1, 3, ["a", "b", "c"]));
  expect(show(done)).toEqual(["Week 1: C", "C 1/1", "A 0/1", "B 0/1"]);
  expect(show(noteWaits(done, snap(2, 4, [])))).toEqual(["Week 1: C", "C 1/1", "A 0/1", "B 0/1"]);
});

it("counts everyone who hadn't played by the advance", () => {
  expect(show(run(snap(1, 1, ["a"]), snap(2, 2, [])))[0]).toBe("Week 1: B and C");
});

it("blames nobody when all finish in one update", () => {
  expect(show(run(snap(1, 1, []), snap(1, 2, ["a", "b", "c"])))[0]).toContain("nobody");
});

it("skips a week it lost sight of, and ignores failed or older updates", () => {
  expect(show(run(snap(1, 1, ["a"]), snap(2, 99, [])))).toEqual([null]);
  const log = run(snap(1, 5, ["a"]));
  expect(noteWaits(log, snap(1, 9, ["b"], { syncFailed: true }))).toBe(log);
  expect(noteWaits(log, snap(1, 4, ["b"]))).toBe(log);
});

it("skips weeks without games", () => {
  const off = snap(3, 3, [], { week: { id: "off", label: "Offseason", games: [], noGames: true } });
  expect(show(run(off, snap(4, 4, [])))).toEqual([null]);
});

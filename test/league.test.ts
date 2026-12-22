import { describe, expect, it } from "vitest";
import { act, buildView, ingest, newRecord, reminderText } from "../src/core/league.ts";
import type { Game, LeagueRecord, Member, Snapshot, Week } from "../src/core/types.ts";

const T = 1_800_000_000_000;
const MIN = 60_000;

const member = (id: string, over: Partial<Member> = {}): Member => ({
  id, name: id.toUpperCase(), team: `${id} State`, ready: false, autopilot: false, tracker: false, ...over,
});
const game = (away: string, home: string, score?: [number, number]): Game => {
  const side = (s: string, n: number) => ({ team: `${s} State`, memberId: s.startsWith("cpu") ? null : s, score: n });
  return { away: side(away, score?.[0] ?? 0), home: side(home, score?.[1] ?? 0), played: !!score };
};
const week = (n: number, games: Game[]): Week => ({ id: `w${n}`, label: `Week ${n}`, games });
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  leagueName: "Test", syncedAt: T, syncEveryMs: 30 * MIN, syncFailed: false,
  members: [member("a"), member("b"), member("c"), member("d")],
  // d has a bye
  week: week(6, [game("a", "b"), game("c", "cpu1")]),
  nextWeek: week(7, [game("a", "cpu2"), game("c", "d")]),
  ...over,
});
const status = (rec: LeagueRecord, id: string, now = T + MIN) =>
  buildView(rec, "player", now).rows.find((r) => r.id === id)!;
const mark = (rec: LeagueRecord, id: string, by = id, at = T + MIN) =>
  act(rec, { type: "mark", weekKey: buildView(rec, "player", at).weekKey, memberId: id, byId: by }, "player", at);
const advance = (rec: LeagueRecord, at = T + MIN) =>
  act(rec, { type: "advance", weekKey: buildView(rec, "commissioner", at).weekKey }, "commissioner", at);

describe("status", () => {
  it("separates not played, played, bye and ready", () => {
    const rec = newRecord(snap({
      members: [member("a"), member("b", { ready: true }), member("c"), member("d")],
      week: week(6, [game("a", "cpu1"), game("c", "cpu2", [41, 10])]),
    }));
    expect(status(rec, "a")).toMatchObject({ status: "not_played", opponent: "at cpu1 State", result: null });
    expect(status(rec, "b")).toMatchObject({ status: "ready", opponent: null });
    expect(status(rec, "c")).toMatchObject({ status: "played", result: "W 41-10" });
    expect(status(rec, "d")).toMatchObject({ status: "bye", opponent: null });
  });

  it("links a result to its box score only once the game is played", () => {
    const done = { ...game("a", "b", [17, 20]), box: "2038-1" }, open = { ...game("c", "cpu1"), box: "2038-2" };
    const rec = newRecord(snap({ week: week(6, [done, open]) }));
    expect(["a", "b", "c", "d"].map((x) => status(rec, x).box)).toEqual(["2038-1", "2038-1", null, null]);
    expect(status(advance(rec), "a").box).toBeNull();
  });

  it("shows results from each side, own score first", () => {
    const rec = newRecord(snap({ week: week(6, [game("a", "b", [17, 20]), game("c", "cpu1", [7, 7])]) }));
    expect(status(rec, "a").result).toBe("L 17-20");
    expect(status(rec, "b")).toMatchObject({ result: "W 20-17", opponent: "vs a State" });
    expect(status(rec, "c").result).toBe("T 7-7");
  });

  it("counts ready as done even with no game result", () => {
    const rec = newRecord(snap({ members: [member("a", { ready: true }), member("b")] }));
    expect(status(rec, "a").status).toBe("ready");
  });

  it("lists autopilot apart and hides the tracking account", () => {
    const rec = newRecord(snap({ members: [member("a", { autopilot: true }), member("c", { tracker: true, autopilot: true })] }));
    const rows = buildView(rec, "player", T).rows;
    expect(rows.map((r) => [r.id, r.status])).toEqual([["a", "autopilot"]]);
  });
});

describe("taps", () => {
  it("covers both users in a user game and names who tapped", () => {
    const rec = mark(newRecord(snap()), "a", "c");
    expect(status(rec, "a")).toMatchObject({ status: "played", markedBy: "C", result: null });
    expect(status(rec, "b")).toMatchObject({ status: "played", markedBy: "C" });
    expect(status(rec, "c").status).toBe("not_played");
  });

  it("can be undone from either side of the game", () => {
    let rec = mark(newRecord(snap()), "a");
    rec = act(rec, { type: "unmark", weekKey: "w6", memberId: "b" }, "player", T + 2 * MIN);
    expect(status(rec, "a").status).toBe("not_played");
  });

  it("keeps both of two taps applied one after the other", () => {
    const rec = mark(mark(newRecord(snap()), "a"), "c");
    expect(status(rec, "a").status).toBe("played");
    expect(status(rec, "c").status).toBe("played");
  });

  it("gives way to a sync that happened after it, but not before it", () => {
    const tapped = mark(newRecord(snap()), "a", "a", T + 10 * MIN);
    expect(status(ingest(tapped, snap({ syncedAt: T + 5 * MIN })), "a").status).toBe("played");
    expect(status(ingest(tapped, snap({ syncedAt: T + 11 * MIN })), "a").status).toBe("not_played");
  });

  it("is refused for another week, a bye, or someone who isn't in the league", () => {
    const rec = newRecord(snap());
    const m = (o: object) => () => act(rec, { type: "mark", weekKey: "w6", memberId: "a", byId: "a", ...o }, "player", T);
    expect(m({ weekKey: "w5" })).toThrow(/week has changed/);
    expect(m({ memberId: "d" })).toThrow(/bye/);
    expect(m({ memberId: "zz" })).toThrow(/league/);
    expect(m({ byId: "zz" })).toThrow(/league/);
  });
});

describe("new weeks", () => {
  it("clears taps and the deadline when a sync shows a new week", () => {
    let rec = mark(newRecord(snap()), "a");
    rec = act(rec, { type: "setDeadline", weekKey: "w6", at: T + 99 * MIN }, "commissioner", T);
    rec = ingest(rec, snap({ syncedAt: T + 30 * MIN, week: snap().nextWeek!, nextWeek: null }));
    expect(rec).toMatchObject({ taps: [], deadline: null });
  });

  it("starts the next week by hand, hiding old results and ready marks", () => {
    const rec = advance(newRecord(snap({
      members: [member("a", { ready: true }), member("b"), member("c"), member("d")],
      week: week(6, [game("a", "cpu1", [30, 3])]),
    })));
    expect(buildView(rec, "player", T)).toMatchObject({ weekLabel: "Week 7", startedByHand: true, deadline: null });
    expect(status(rec, "a")).toMatchObject({ status: "not_played", result: null, opponent: "at cpu2 State" });
  });

  it("holds until the synced week changes, keeping taps through same-week syncs", () => {
    let rec = mark(advance(newRecord(snap())), "a");
    rec = ingest(rec, snap({ syncedAt: T + 30 * MIN }));
    expect(buildView(rec, "player", T).startedByHand).toBe(true);
    expect(status(rec, "a").status).toBe("played");
  });

  it("keeps the new deadline when the game catches up", () => {
    let rec = advance(newRecord(snap()));
    rec = act(rec, { type: "setDeadline", weekKey: buildView(rec, "player", T).weekKey, at: T + 99 * MIN }, "commissioner", T);
    rec = ingest(rec, snap({ syncedAt: T + 30 * MIN, week: snap().nextWeek!, nextWeek: null }));
    expect(buildView(rec, "player", T)).toMatchObject({ weekLabel: "Week 7", startedByHand: false, deadline: T + 99 * MIN });
  });

  it("undo brings back the taps and deadline", () => {
    let rec = mark(newRecord(snap()), "a");
    rec = act(rec, { type: "setDeadline", weekKey: "w6", at: T + 99 * MIN }, "commissioner", T);
    rec = advance(rec);
    rec = act(rec, { type: "undoAdvance", weekKey: buildView(rec, "player", T).weekKey }, "commissioner", T);
    expect(buildView(rec, "player", T)).toMatchObject({ weekLabel: "Week 6", deadline: T + 99 * MIN });
    expect(status(rec, "a").status).toBe("played");
  });

  it("refuses a tap from a phone still showing the old week", () => {
    const rec = advance(newRecord(snap()));
    expect(() => act(rec, { type: "mark", weekKey: "w6", memberId: "a", byId: "a" }, "player", T)).toThrow(/week has changed/);
  });

  it("without next week's schedule, still counts everyone as not played", () => {
    const rec = advance(newRecord(snap({ nextWeek: null })));
    expect(buildView(rec, "player", T).weekLabel).toBe("New week");
    expect(status(rec, "d").status).toBe("not_played");
    expect(status(mark(rec, "d"), "d").status).toBe("played");
  });
});

describe("safety", () => {
  it("keeps commissioner actions off the league link", () => {
    const rec = newRecord(snap());
    expect(() => act(rec, { type: "advance", weekKey: "w6" }, "player", T)).toThrow(/commissioner/);
    expect(() => act(rec, { type: "setDeadline", weekKey: "w6", at: T }, "player", T)).toThrow(/commissioner/);
    expect(() => act(advance(rec), { type: "undoAdvance", weekKey: "w6+" }, "player", T)).toThrow(/commissioner/);
  });

  it("rejects malformed actions", () => {
    const rec = newRecord(snap());
    for (const bad of [null, {}, { type: "nope", weekKey: "w6" }, { type: "setDeadline", weekKey: "w6", at: "x" }])
      expect(() => act(rec, bad as never, "commissioner", T)).toThrow();
  });

  it("ignores a sync older than the one it has", () => {
    const rec = newRecord(snap());
    expect(ingest(rec, snap({ syncedAt: T - 1, leagueName: "Old" }))).toBe(rec);
  });

  it("warns when updates are late or failing", () => {
    const at = (min: number, over = {}) => buildView(newRecord(snap(over)), "player", T + min * MIN).freshness;
    expect(at(40)).toBe("ok");
    expect(at(61)).toBe("stale");
    expect(at(1, { syncFailed: true })).toBe("failed");
  });
});

describe("reminder", () => {
  it("names who is left, what they need to do, and the deadline", () => {
    const rec = newRecord(snap({ week: week(6, [game("a", "cpu1"), game("b", "cpu3"), game("c", "cpu2", [41, 10])]) }));
    expect(reminderText(buildView(rec, "player", T), "Thu 9 PM"))
      .toBe("Week 6: still waiting on A and B to play. C and D need to ready up. Advance is Thu 9 PM.");
  });
  it("says so when everyone is ready", () => {
    const rec = newRecord(snap({ members: [member("a", { ready: true })] }));
    expect(reminderText(buildView(rec, "player", T), null)).toBe("Week 6: everyone is ready to advance.");
  });
});

it("in a stage with no games, people only need to ready up", () => {
  const rec = newRecord(snap({ week: { id: "off", label: "Offseason", games: [], noGames: true }, nextWeek: null }));
  expect(buildView(rec, "player", T)).toMatchObject({ noGames: true });
  expect(status(rec, "a").status).toBe("bye");
  expect(() => mark(rec, "a")).toThrow(/no games/);
});

it("keeps newer data but warns when an older, failed sync comes in", () => {
  const rec = ingest(newRecord(snap()), snap({ syncedAt: T - 1, syncFailed: true }));
  expect(rec.snapshot).toMatchObject({ syncedAt: T, syncFailed: true });
});

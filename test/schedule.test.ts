import { expect, it } from "vitest";
import { act, buildView, ingest, newRecord } from "../src/core/league.ts";
import { nextTime, validSchedule } from "../src/core/schedule.ts";
import type { LeagueRecord, Snapshot } from "../src/core/types.ts";

const weekKey = (rec: LeagueRecord) => buildView(rec, "player", 0).weekKey;
const MWF = { days: [1, 3, 5], time: "21:00", zone: "America/New_York" };
/** Dates are 2026: Tuesday is December 22. Eastern time is five hours behind UTC. */
const at = (s: string) => Date.parse(`${s}:00-05:00`);
const TUE = at("2026-12-22T17:00"), WED9 = at("2026-12-23T21:00"), FRI9 = at("2026-12-25T21:00"), MON9 = at("2026-12-28T21:00");
const snap = (n: number, syncedAt: number): Snapshot => ({
  leagueName: "L", syncedAt, syncEveryMs: 1, syncFailed: false, members: [],
  week: { id: `w${n}`, label: `Week ${n}`, games: [] }, nextWeek: { id: `w${n + 1}`, label: `Week ${n + 1}`, games: [] },
});
const run = (rec: LeagueRecord, a: object, now: number) => act(rec, { weekKey: weekKey(rec), ...a } as never, "commissioner", now);
const on = run(newRecord(snap(11, TUE)), { type: "setSchedule", schedule: MWF }, TUE);

it("finds the next scheduled time, through clock changes", () => {
  expect(nextTime(MWF, TUE)).toBe(WED9);
  expect(nextTime(MWF, WED9)).toBe(FRI9);
  expect(nextTime(MWF, FRI9)).toBe(MON9);
  // Clocks go forward on Sunday, March 14, 2027.
  expect(new Date(nextTime(MWF, Date.parse("2027-03-13T12:00Z"))).toISOString()).toBe("2027-03-16T01:00:00.000Z");
  expect(new Date(nextTime({ days: [0], time: "00:30", zone: "Asia/Tokyo" }, Date.parse("2026-12-26T15:00Z"))).toISOString()).toBe("2026-12-26T15:30:00.000Z");
});

it("sets this week's time when turned on, and each new week's after that", () => {
  expect(on.deadline).toBe(WED9);
  const late = ingest(on, snap(12, WED9 + 30 * 60_000));
  expect(late).toMatchObject({ deadline: FRI9, schedule: MWF });
  // Advancing a few hours early shouldn't leave the new week due the same night.
  expect(ingest(on, snap(12, at("2026-12-23T15:00"))).deadline).toBe(FRI9);
  const hand = run(on, { type: "advance" }, WED9);
  expect(hand.deadline).toBe(FRI9);
  expect(ingest(hand, snap(12, WED9 + 1)).deadline).toBe(FRI9);
  expect(run(hand, { type: "undoAdvance" }, WED9)).toMatchObject({ deadline: WED9, automatic: WED9 });
});

it("lets the commissioner change one week and go back", () => {
  const thu = at("2026-12-24T20:00");
  const other = run(on, { type: "setDeadline", at: thu }, TUE);
  expect(buildView(other, "commissioner", TUE)).toMatchObject({ deadline: thu, overridden: true, schedule: MWF });
  expect(buildView(other, "player", TUE)).not.toHaveProperty("schedule");
  expect(ingest(other, snap(11, TUE + 1)).deadline).toBe(thu);
  expect(buildView(run(other, { type: "backToSchedule" }, TUE), "commissioner", TUE)).toMatchObject({ deadline: WED9, overridden: false });
  expect(ingest(other, snap(12, thu)).deadline).toBe(FRI9);
  const cleared = run(on, { type: "setDeadline", at: null }, TUE);
  expect(ingest(cleared, snap(11, FRI9)).deadline).toBeNull();
  expect(ingest(cleared, snap(12, WED9)).deadline).toBe(FRI9);
});

it("moves to the next time when an advance is missed", () => {
  expect(ingest(on, snap(11, WED9 + 3_600_000)).deadline).toBe(WED9);
  expect(ingest(on, snap(11, WED9 + 13 * 3_600_000)).deadline).toBe(FRI9);
  const off = run(on, { type: "setSchedule", schedule: null }, TUE);
  expect(off.deadline).toBe(WED9);
  expect(ingest(off, snap(11, FRI9)).deadline).toBe(WED9);
  expect(ingest(off, snap(12, WED9)).deadline).toBeNull();
});

it("refuses players and bad schedules", () => {
  expect(() => act(on, { type: "setSchedule", weekKey: weekKey(on), schedule: MWF }, "player", TUE)).toThrow();
  for (const s of [undefined, {}, { ...MWF, days: [] }, { ...MWF, days: [7] }, { ...MWF, time: "25:00" }, { ...MWF, zone: "Nowhere/X" }]) expect(validSchedule(s)).toBe(false);
  expect(() => run(on, { type: "setSchedule", schedule: { ...MWF, days: [] } }, TUE)).toThrow("Pick at least one day");
});

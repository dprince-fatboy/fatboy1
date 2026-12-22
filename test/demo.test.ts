import { expect, it } from "vitest";
import { demoSnapshot, nextDemoSnapshot } from "../src/core/demo.ts";
import { act, buildView, ingest, newRecord } from "../src/core/league.ts";

const T = 1_800_000_000_000;
const statuses = (rec: ReturnType<typeof newRecord>) => new Set(buildView(rec, "player", T).rows.map((r) => r.status));

it("opens mid-week with something in every group", () => {
  expect(statuses(newRecord(demoSnapshot(T)))).toEqual(new Set(["not_played", "played", "bye", "ready", "autopilot"]));
});

it("no demo game ends in a tie, and updates finish the week and start the next", () => {
  let rec = newRecord(demoSnapshot(T));
  const seen = new Set<string>();
  for (let i = 1; i < 40; i++) {
    rec = ingest(rec, nextDemoSnapshot(rec, T + i));
    const v = buildView(rec, "player", T);
    seen.add(v.weekLabel);
    for (const r of v.rows) expect(r.result ?? "").not.toMatch(/^T/);
  }
  expect(seen.size).toBeGreaterThan(3);
});

it("catches up after the week is started by hand", () => {
  let rec = act(newRecord(demoSnapshot(T)), { type: "advance", weekKey: "6" }, "commissioner", T);
  rec = ingest(rec, nextDemoSnapshot(rec, T));
  expect(buildView(rec, "player", T)).toMatchObject({ weekLabel: "Week 7", startedByHand: false });
});

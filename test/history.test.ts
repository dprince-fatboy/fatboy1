import type { HistoryEntry } from "cfb27-dynasty";
import { expect, it } from "vitest";
import { demoHistory, demoSnapshot } from "../src/core/demo.ts";
import { buildHistory } from "../src/core/history.ts";
import { newRecord } from "../src/core/league.ts";
import { toHistory } from "../src/dynasty-api.ts";

const rec = newRecord(demoSnapshot(1e12));
const team = (name: string, user?: string, record = "10-2") => ({ name, team_key: 1, record, user });
const title = (season: number, over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  kind: "national_championship", title: "National Championships", season, conference: "", team: team("Texas", "Mike"), opponent: team("Georgia"), result: "45-41", ...over,
});
const award = (season: number, name: string, over: Partial<HistoryEntry> = {}): HistoryEntry =>
  ({ kind: "award", title: name, season, conference: "SEC", name: "Joe Smith", position: "QB", team: team("Texas", "Mike"), ...over });

it("leaves out real history from before the dynasty", () => {
  const real = award(1999, "Heisman Trophy", { team: { name: "Wisconsin", team_key: 0 } });
  expect(buildHistory(rec, toHistory([title(2027), title(2026, { team: team("Iowa"), opponent: undefined }), real]), "player").seasons.map((s) => s.season)).toEqual([2027, 2026]);
  const none = toHistory([real]);
  expect(buildHistory(rec, none, "player")).toEqual({ trophies: [], seasons: [], note: null });
  expect(buildHistory(rec, none, "commissioner").note).toContain("1 seasons were sent");
  expect(toHistory([])).toEqual({ items: [] });
});

it("words each season, users named and the Heisman first", () => {
  const conf = title(2027, { kind: "conference_championship", title: "Conference Championships", conference: "SEC", team: team("Georgia"), opponent: team("Texas", "Mike"), result: "20-17" });
  const [s] = buildHistory(rec, toHistory([title(2027), conf, award(2027, "Maxwell Award"), award(2027, "Heisman Trophy", { team: team("Iowa") }), { ...title(2027), kind: "mystery" }]), "player").seasons;
  expect(s).toEqual({
    season: 2027, champion: "Mike (Texas)",
    national: [{ text: "Mike (Texas) beat Georgia 45-41", user: true }],
    conference: [{ text: "SEC: Georgia beat Mike (Texas) 20-17", user: false }],
    awards: [{ text: "Heisman Trophy: Joe Smith, QB, Iowa", user: false }, { text: "Maxwell Award: Joe Smith, QB, Mike (Texas)", user: true }],
  });
});

it("counts trophies by user, national titles first, without the tracker", () => {
  const h = buildHistory(rec, toHistory([title(2027, { team: team("Ohio State", "Dave") }), award(2027, "A"), award(2027, "B"), title(2026, { team: team("Kent State", "Tracking account") })]), "player");
  expect(h.trophies).toEqual([{ name: "Dave", national: 1, conference: 0, awards: 0 }, { name: "Mike", national: 0, conference: 0, awards: 2 }]);
  expect(JSON.stringify(h)).not.toContain("Tracking account");
});

it("the made-up league has a trophy case", () => {
  const h = buildHistory(rec, demoHistory(), "player");
  expect(h.trophies[0]).toEqual({ name: "Dave", national: 1, conference: 2, awards: 1 });
  expect(h.seasons).toHaveLength(2);
});

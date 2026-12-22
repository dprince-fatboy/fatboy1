import type { Game, League, Member } from "cfb27-dynasty";
import { expect, it } from "vitest";
import { buildView, newRecord } from "../src/core/league.ts";
import { toSnapshot } from "../src/dynasty-api.ts";

const ISO = "2026-12-22T12:00:00Z";
const period = (id: number, text: string) => ({ id, season: 2027, season_text: text, first_seen_at: ISO, last_seen_at: ISO });
const league = (text = "2027 Wk 6", over: Partial<League> = {}): League => ({
  league_id: 1, name: "Real League", season_text: text, calendar_year: 2027, status: "active",
  last_sync_at: ISO, last_sync_status: "ok", current_period: period(40, text), seasons: [2027], ...over,
});
const member = (id: number, over: Partial<Member> = {}): Member => ({
  user_id: id, user_name: `P${id}`, team_key: id, team_name: `Team${id}`, role: "", online: false,
  ready_to_advance: false, game_result: "", opponent: "", recruiting_hours: 0, auto_pilot: "Off", captured_at: ISO, ...over,
});
const game = (wk: string, home: number, away: number, played = false, season = 2027): Game => {
  const side = (id: number, score: number) => ({ team: id < 0 ? "Iowa" : `Team${id}`, team_key: id, score, user_id: id < 0 ? -1 : id });
  return { key: 1, season, week: 0, displayed_week: wk, date: "", matchup: "", result: "", played, home: side(home, 28), away: side(away, 14), kind: "user_vs_cpu", has_box_score: false, updated_at: ISO };
};
const map = (o: { league?: League; members?: Member[]; games?: Game[]; period?: ReturnType<typeof period> } = {}, tracker = "") => {
  const l = o.league ?? league();
  return toSnapshot({ league: l, period: o.period ?? l.current_period!, members: o.members ?? [member(1), member(2)], games: o.games ?? [game("Week 6", 1, -1, true)] }, { trackerName: tracker, syncEveryMs: 1 });
};

it.each(["6", "Week 6", "Wk 6"])("finds this week's games when they are labelled %s", (label) => {
  const s = map({ games: [game("5", 1, -1), game(label, 1, -1, true), game(label, 2, -1, true, 2026), game("7", 1, 2), game("16", 2, -1)] });
  expect(s.week).toMatchObject({ id: "40", label: "Week 6", games: [{ played: true, home: { memberId: "1", score: 28 }, away: { memberId: null, team: "Iowa" } }] });
  expect(s.week.games).toHaveLength(1);
  expect(s.nextWeek).toMatchObject({ label: "Week 7", games: [{ away: { memberId: "2" } }] });
});

it("reads ready, autopilot and the tracking account", () => {
  const s = map({ members: [member(1, { ready_to_advance: true }), member(2, { auto_pilot: "Unlimited" }), member(3, { user_name: "DynSync" })] }, "dynsync");
  expect(s.members.map((m) => [m.ready, m.autopilot, m.tracker])).toEqual([[true, false, false], [false, true, false], [false, false, true]]);
});

it("never hides someone behind an autopilot value it doesn't know", () => {
  expect(map({ members: [member(1, { auto_pilot: "Mystery" })] }).members[0].autopilot).toBe(false);
});

it("marks a stage with no games, such as the offseason", () => {
  expect(map({ league: league("2027 Offseason"), games: [game("6", 1, -1)] }).week).toMatchObject({ label: "Offseason", games: [], noGames: true });
});

it("matches named weeks by text", () => {
  expect(map({ league: league("2027 Bowl Week 1"), games: [game("Bowl Week 1", 1, -1), game("1", 1, -1)] }).week.games).toHaveLength(1);
});

it("refuses to guess when games exist but can't be matched", () => {
  expect(() => map({ games: [game("huh", 1, -1)] })).toThrow(/match/);
  expect(() => map({ league: league("2027 Conf Champ"), members: [member(1, { opponent: "Iowa" })], games: [game("6", 1, -1)] })).toThrow(/match/);
});

it("refuses a member list from an older week than the league's", () => {
  expect(() => map({ period: period(39, "2027 Wk 5") })).toThrow(/older week/);
});

it("flags failed syncs, and says so before the first one", () => {
  expect(map().syncFailed).toBe(false);
  expect(map({ league: league(undefined, { status: "needs_sync_account" }) }).syncFailed).toBe(true);
  expect(map({ league: league(undefined, { last_sync_status: "failed" }) }).syncFailed).toBe(true);
  expect(() => map({ league: league(undefined, { last_sync_at: null }) })).toThrow(/first update/);
});

it("passes on what the game said, to the commissioner only", () => {
  const rec = newRecord(map({ members: [member(1, { ready_to_advance: true, game_result: "W 35-21", opponent: "Iowa" })], games: [game("6", 1, -1)] }));
  expect(buildView(rec, "commissioner", 0).rows[0]).toMatchObject({ status: "ready", result: null, sourceNote: expect.stringMatching(/played no.*result "W 35-21"/) });
  expect(buildView(rec, "player", 0).rows[0].sourceNote).toBeNull();
});

import type { Game, League, Member } from "cfb27-dynasty";
import { expect, it } from "vitest";
import { buildView, newRecord } from "../src/core/league.ts";
import { toLeagueData, toPlayers, toSnapshot } from "../src/dynasty-api.ts";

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

// The real league that showed week labels can't be trusted: the game said
// Week 9, and the schedule's "9" held the following week's games.
const real = (style: (result: string, where: string, team: string) => Partial<Member>) => {
  const g = (week: number, label: string, home: [number, string, number], away: [number, string, number], played: boolean): Game => {
    const side = ([id, team, score]: [number, string, number]) => ({ team, team_key: 0, score, user_id: id });
    return { ...game(label, 1, -1, played), week, home: side(home), away: side(away) };
  };
  return map({
    league: league("2027 Wk 9"),
    members: [
      member(1, { ...style("W 35-7", "vs", "Miami"), team_name: "Florida State", ready_to_advance: true }),
      member(2, { ...style("", "at", "Texas"), team_name: "Alabama" }),
      member(3, { ...style("W 59-21", "at", "Mississippi State"), team_name: "LSU", ready_to_advance: true }),
    ],
    games: [
      g(8, "8", [1, "Florida State", 35], [-1, "Miami", 7], true), g(8, "8", [-1, "Texas", 0], [2, "Alabama", 0], false),
      g(8, "8", [-1, "Mississippi State", 21], [3, "LSU", 59], true),
      g(9, "9", [-1, "North Carolina", 0], [1, "Florida State", 0], false), g(9, "9", [-1, "Texas A&M", 0], [2, "Alabama", 0], false),
      g(9, "9", [3, "LSU", 0], [-1, "Texas", 0], false),
    ],
  });
};
const styles = {
  "separate fields": (result: string, _w: string, team: string) => ({ game_result: result, opponent: team }),
  "with vs and rank": (result: string, w: string, team: string) => ({ game_result: result, opponent: `${w} 23 ${team}` }),
  "all in one line": (result: string, w: string, team: string) => ({ game_result: `${result} ${w} 14 ${team}`.trim(), opponent: "" }),
};

it.each(Object.entries(styles))("finds the right week by opponent, not label (%s)", (_name, style) => {
  const s = real(style);
  const rows = buildView(newRecord(s), "player", 0).rows;
  expect(rows.map((r) => [r.opponent, r.result, r.status])).toEqual([
    ["vs Miami", "W 35-7", "ready"], ["at Texas", null, "not_played"], ["at Mississippi State", "W 59-21", "ready"],
  ]);
  expect(s.week.label).toBe("Week 9");
  expect(s.nextWeek).toMatchObject({ label: "Week 10" });
  expect(s.nextWeek!.games[0].home.team).toBe("North Carolina");
});

it("counts someone as played from the member list even if the schedule lags", () => {
  const s = map({ members: [member(1, { game_result: "L 17-20", opponent: "Iowa" })], games: [game("6", 1, -1)] });
  expect(buildView(newRecord(s), "player", 0).rows[0]).toMatchObject({ status: "played", result: "L 17-20" });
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

it("shows no matchups rather than wrong ones when the week can't be matched", () => {
  const s = map({ members: [member(1, { opponent: "Nobody U", ready_to_advance: true }), member(2, { opponent: "Else U" })], games: [game("6", 1, -1), game("6", 2, -1)] });
  expect(s.week).toMatchObject({ games: [], gamesUnknown: true });
  expect(buildView(newRecord(s), "player", 0).rows).toMatchObject([{ status: "ready", opponent: null }, { status: "not_played", opponent: null }]);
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
  expect(buildView(rec, "commissioner", 0).rows[0]).toMatchObject({ status: "ready", result: "W 35-21", sourceNote: expect.stringMatching(/result "W 35-21".*played no/) });
  expect(buildView(rec, "player", 0).rows[0].sourceNote).toBeNull();
});

it("labels the season from the week it's sure of, not the schedule's own numbers", () => {
  const l = league("2027 Wk 9");
  const g = (week: number, shown: string, away: string): Game => ({ ...game(shown, 1, -1), week, away: { team: away, team_key: 0, score: 0, user_id: -1 } });
  const d = { league: l, period: l.current_period!, members: [member(1, { opponent: "Miami" })], games: [g(8, "8", "Miami"), g(9, "9", "Duke"), g(15, "Bowls", "Iowa")] };
  expect(toLeagueData(d, [], []).seasons[0].games.map((x) => [x.label, !!x.current])).toEqual([["Week 9", true], ["Week 10", false], ["Bowls", false]]);
});

it("hides Dynasty API's shared accounts without any setup", () => {
  expect(map({ members: [member(1, { user_name: "pc-sync-01" }), member(2)] }).members.map((m) => m.tracker)).toEqual([true, false]);
});

it("names award weeks from the schedule, and only for the same season", () => {
  const l = league("2027 Wk 9");
  const g = (week: number, shown: string, away: string): Game => ({ ...game(shown, 1, -1), week, away: { team: away, team_key: 0, score: 0, user_id: -1 } });
  const d = { league: l, period: l.current_period!, members: [member(1, { opponent: "Miami" })], games: [g(7, "7", "Rice"), g(8, "8", "Miami")] };
  const awards = (season: number) => ({ season, data: [{ season, week: 7, name: "X", award: "A", conference: "", team_key: 1 }, { season, week: 3, name: "Y", award: "A", conference: "", team_key: 1 }] as never });
  const labels = (season: number) => toPlayers({ heisman: null, stats: null, awards: awards(season) }, new Map(), d).weekly!.winners.map((w) => w.label);
  expect(labels(2027)).toEqual(["Week 8", ""]);
  expect(labels(2026)).toEqual(["", ""]);
});

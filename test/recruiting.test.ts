import type { Recruit, RecruitEvent, RecruitingClass } from "cfb27-dynasty";
import { expect, it } from "vitest";
import { demoRecruiting, demoSnapshot } from "../src/core/demo.ts";
import { newRecord } from "../src/core/league.ts";
import { buildRecruiting } from "../src/core/recruiting.ts";
import { toRecruiting } from "../src/dynasty-api.ts";

const rec = newRecord(demoSnapshot(1e12)); // Mike u1 Texas, Dave u2 Ohio State, tracker Kent State
const keys = new Map([[10, "u1"], [20, "u2"], [99, "tracker"]]);
const cls = (team_key: number, name: string, rank: number): RecruitingClass => ({
  rank, conference_rank: 1, team_key, name, nickname: "", conference: "SEC", class_year: 2039, points: 1,
  commits: { five_star: 1, four_star: 2, three_star: 3, two_star: 0, one_star: 0, total: 6 }, nil_committed: 0, prestige_stars: 5, user_team: true,
});
const recruit = (name: string, school: string | null, over: Partial<Recruit> = {}) =>
  ({ name, position: "QB", stars: 4, national_rank: 50, signed: false, dev_trait: null, transfer: false, transfer_from: null, school: school && { team_id: 1, name: school }, ...over }) as Recruit;
const event = (kind: string, to: string | null, from?: string, over: Partial<RecruitEvent> = {}): RecruitEvent => ({
  kind, period_id: 1, season_text: "2038 Wk 9", prospect_key: 1, name: "Joe Smith", position: "QB", stars: 4, national_rank: 12,
  school: to === null ? null : { team_id: 1, name: to }, previous_school: from, transfer: false, ...over,
});
const build = (o: { classes?: RecruitingClass[]; recruits?: Recruit[]; events?: RecruitEvent[] }) =>
  buildRecruiting(rec, toRecruiting({ classes: [], recruits: [], events: [], notYet: [], ...o }, rec.snapshot.members, keys));

it("ranks only the league's users, unranked last, without the tracker", () => {
  const info = build({ classes: [cls(10, "Texas", 0), cls(99, "Kent State", 1), cls(20, "Ohio State", 8), cls(55, "Georgia", 2)] });
  expect(info.classes.map((c) => [c.name, c.rank, c.five, c.total])).toEqual([["Dave", 8, 1, 6], ["Mike", 0, 1, 6]]);
});

it("lists each user's commits, best first, telling similar schools apart", () => {
  const info = build({
    classes: [cls(10, "Texas", 3)],
    recruits: [recruit("Low", "Texas", { stars: 3 }), recruit("B", "Texas"), recruit("A", "Texas", { national_rank: 9 }), recruit("Not mine", "Texas A&M"), recruit("Portal", "Texas", { stars: 5, transfer: true, transfer_from: { name: "Iowa", rank: null, user_team: false } })],
  });
  expect(info.classes[0].commits.map((c) => [c.name, c.transferFrom])).toEqual([["Portal", "Iowa"], ["A", null], ["B", null], ["Low", null]]);
});

it("copes with a school spelled differently in the class list", () => {
  const info = build({ classes: [cls(20, "The Ohio State", 1)], recruits: [recruit("A", "The Ohio State")], events: [event("commit", "The Ohio State")] });
  expect(info.classes[0].commits).toHaveLength(1);
  expect(info.news[0].text).toBe("4-star QB Joe Smith (#12) committed to Dave (Ohio State)");
});

it("words commits, flips, decommits and signings, and skips other schools' news", () => {
  const info = build({
    events: [
      event("commit", "Texas", "Ohio State"), event("commit", "Georgia", "Texas"), event("decommit", null, "Texas"),
      event("sign", "Texas", undefined, { transfer: true, season_text: "2038 Signing Day" }), event("commit", "Georgia"), event("sign", "Georgia", "Texas"), event("mystery", "Texas"),
    ],
  });
  expect(info.news).toEqual([
    { when: "Week 9", text: "4-star QB Joe Smith (#12) flipped from Dave (Ohio State) to Mike (Texas)", bad: false },
    { when: "Week 9", text: "4-star QB Joe Smith (#12) flipped from Mike (Texas) to Georgia", bad: true },
    { when: "Week 9", text: "4-star QB Joe Smith (#12) decommitted from Mike (Texas)", bad: true },
    { when: "Signing Day", text: "4-star QB Joe Smith (transfer) signed with Mike (Texas)", bad: false },
  ]);
});

it("the made-up league fills both sections", () => {
  const info = buildRecruiting(rec, demoRecruiting());
  expect(info.classes).toHaveLength(8);
  expect(info.classes.every((c) => c.commits.length === c.total)).toBe(true);
  expect(info.news).toHaveLength(5);
});

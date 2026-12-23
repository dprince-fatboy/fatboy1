// @ts-expect-error The project has no Node types; this test only needs these two.
import { readFileSync } from "node:fs";
// @ts-expect-error Same.
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

// Real Google Flights times for Saturday 2027-02-06, in the shape SerpApi documents.
// Houston's round-trip prices are made up; Shreveport's are real.
type Leg = [airline: string, from: string, dep: string, to: string, arr: string];
const D = "2027-02-06";
const flight = (price: number, token: string | null, ...legs: Leg[]) => ({
  price, type: "Round trip", ...(token ? { departure_token: token } : {}),
  flights: legs.map(([airline, from, dep, to, arr]) => ({
    airline, departure_airport: { id: from, time: `${D} ${dep}` }, arrival_airport: { id: to, time: arr.includes(" ") ? arr : `${D} ${arr}` },
  })),
});
type Answer = { best_flights?: ReturnType<typeof flight>[]; other_flights?: ReturnType<typeof flight>[] };
const OUT: Answer = {
  best_flights: [
    flight(90, "late", ["Frontier", "IAH", "21:22", "MCO", "2027-02-07 00:46"]),
    flight(120, "afternoon", ["Frontier", "IAH", "13:44", "MCO", "17:11"]),
  ],
  other_flights: [
    flight(146, "iah", ["Frontier", "IAH", "6:25", "MCO", "9:51"]),
    flight(353, "shv-late", ["American", "SHV", "08:10", "CLT", "11:35"], ["American", "CLT", "14:11", "MCO", "16:00"]),
    flight(436, "shv", ["American", "SHV", "07:06", "DFW", "08:40"], ["American", "DFW", "09:35", "MCO", "13:13"]),
  ],
};
const BACK: Record<string, Answer> = {
  iah: { best_flights: [
    flight(146, null, ["Frontier", "MCO", "10:58", "IAH", "12:59"]),
    flight(150, null, ["Southwest", "MCO", "18:00", "HOU", "19:15"]),
    flight(175, null, ["Frontier", "MCO", "21:48", "IAH", "23:41"]),
  ] },
  shv: { other_flights: [
    flight(436, null, ["American", "MCO", "16:59", "DFW", "19:15"], ["American", "DFW", "20:54", "SHV", "21:58"]),
    flight(442, null, ["American", "MCO", "17:44", "DFW", "20:00"], ["American", "DFW", "20:54", "SHV", "21:58"]),
  ] },
};

type Mail = { to: string; subject: string; htmlBody: string; body: string };
type Opts = { out?: Answer; http?: (date: string, n: number) => [number, object] | null; dates?: string[]; props?: Record<string, string>; today?: string };
function setup(opts: Opts = {}) {
  const mails: Mail[] = [], calls: Record<string, string>[] = [], hours: number[] = [];
  const props: Record<string, string> = opts.props ?? { SERPAPI_KEY: "test-key", SEND_TO: "her@example.com" };
  const clock = { today: opts.today ?? "2026-12-23", tick: 0 };
  let triggers = [{ getHandlerFunction: () => "checkFares" }, { getHandlerFunction: () => "somethingElse" }];
  const builder: any = { timeBased: () => builder, everyDays: () => builder, inTimezone: () => builder, nearMinute: () => builder, atHour: (h: number) => (hours.push(h), builder), create: () => {} };
  const ctx: any = {
    console,
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k: string) => props[k] ?? null, getProperties: () => ({ ...props }),
      setProperty: (k: string, v: string) => { props[k] = v; }, deleteProperty: (k: string) => { delete props[k]; },
    }) },
    Utilities: { formatDate: (_d: Date, _z: string, f: string) => (f === "yyyy-MM-dd" ? clock.today : "Wed 1:02 PM"), sleep() {} },
    MailApp: { sendEmail: (m: Mail) => mails.push(m) },
    ScriptApp: { getProjectTriggers: () => triggers, deleteTrigger: (t: any) => { triggers = triggers.filter((x) => x !== t); }, newTrigger: () => builder },
    UrlFetchApp: { fetch: (url: string) => {
      const p = Object.fromEntries(new URL(url).searchParams) as Record<string, string>;
      calls.push(p);
      const bad = opts.http?.(p.outbound_date!, calls.length);
      const answer = p.departure_token ? BACK[p.departure_token] ?? {} : opts.out ?? OUT;
      const [code, body] = bad ?? [200, { search_metadata: { google_flights_url: "https://www.google.com/travel/flights?tfs=x" }, ...JSON.parse(JSON.stringify(answer).replaceAll(D, p.outbound_date!)) }];
      return { getResponseCode: () => code, getContentText: () => JSON.stringify(body) };
    } },
  };
  runInNewContext(readFileSync("flight-emails/Code.gs", "utf8") + "\nglobalThis.SETTINGS = SETTINGS;", ctx);
  // Each check gets a later time, so "checked longest ago" is well defined.
  ctx.now = () => ++clock.tick;
  ctx.SETTINGS.DATES = opts.dates ?? [D];
  return { ctx, mails, calls, hours, props, clock, triggers: () => triggers };
}
const daysOf = (calls: Record<string, string>[]) => calls.filter((c) => !c.departure_token).map((c) => c.outbound_date);

test("finds the cheapest day trip that leaves time in Orlando and returns to the same airport", () => {
  const { ctx, mails, calls } = setup();
  ctx.checkFares();
  expect(mails[0]!.to).toBe("her@example.com");
  expect(mails[0]!.subject).toBe("$175 Houston to Orlando and back, Sat, Feb 6");
  expect(mails[0]!.body).toContain("Go: IAH 6:25 AM to MCO 9:51 AM, Frontier, nonstop");
  expect(mails[0]!.body).toContain("Back: MCO 9:48 PM to IAH 11:41 PM, Frontier, nonstop");
  expect(mails[0]!.body).toContain("11 hr 57 min in Orlando");
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({ engine: "google_flights", departure_id: "IAH,HOU,SHV", arrival_id: "MCO", type: "1", outbound_date: D, return_date: D });
});

test("still shows the other city, as a starting price", () => {
  const { ctx, mails } = setup();
  ctx.checkFares();
  expect(mails[0]!.body).toContain("Shreveport: from $436");
});

test("prices Shreveport fully when it is the only one", () => {
  const { ctx, mails } = setup({ out: { other_flights: OUT.other_flights!.slice(1) } });
  ctx.checkFares();
  expect(mails[0]!.subject).toContain("$442 Shreveport");
  expect(mails[0]!.body).toContain("Houston: none shown");
});

test("checks Friday through Monday of an upcoming weekend, all four the first time", () => {
  const { ctx, calls, mails } = setup({ dates: [] });
  ctx.checkFares();
  expect(daysOf(calls)).toEqual(["2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11"]);
  expect(mails[0]!.body.match(/^\$175 Houston/gm)).toHaveLength(4);
});

test("after that, each email rechecks the day checked longest ago", () => {
  const { ctx, calls, mails } = setup({ dates: [] });
  ctx.checkFares();
  calls.length = 0;
  for (let i = 0; i < 5; i++) ctx.checkFares();
  expect(daysOf(calls)).toEqual(["2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11", "2027-01-08"]);
  expect(mails.at(-1)!.body.match(/^\$175 Houston/gm)).toHaveLength(4);
  expect(mails.at(-1)!.body).toContain("Checked Wed 1:02 PM");
});

test("stays inside 250 searches in any 31 days, and forgets old weekends", () => {
  const { ctx, calls, clock, props } = setup({ dates: [] });
  const perDay: number[] = [];
  for (let day = 0; day < 90; day++) {
    clock.today = new Date(Date.UTC(2026, 11, 23 + day)).toISOString().slice(0, 10);
    const before = calls.length;
    for (let i = 0; i < 3; i++) ctx.checkFares();
    perDay.push(calls.length - before);
  }
  const worst = Math.max(...perDay.slice(0, -30).map((_, i) => perDay.slice(i, i + 31).reduce((a, b) => a + b)));
  expect(worst).toBeLessThanOrEqual(250);
  expect(Object.keys(props).filter((k) => k.startsWith("day:"))).toHaveLength(4);
});

test("retries a failed search", () => {
  const { ctx, mails } = setup({ http: (_d, n) => (n === 1 ? [503, {}] : null) });
  ctx.checkFares();
  expect(mails[0]!.subject).toContain("$175 Houston");
});

test("says which day it couldn't check, and keeps the others", () => {
  const { ctx, mails } = setup({ dates: [], http: (d) => (d === "2027-01-09" ? [503, {}] : null) });
  ctx.checkFares();
  expect(mails[0]!.body).toContain("Couldn't check this time: Sat, Jan 9");
  expect(mails[0]!.body.match(/^\$175 Houston/gm)).toHaveLength(3);
});

test("explains when the searches run out, and still shows the last prices", () => {
  let out = false;
  const { ctx, mails } = setup({ http: () => (out ? [429, { error: "Your account has run out of searches." }] : null) });
  ctx.checkFares();
  out = true;
  ctx.checkFares();
  expect(mails[1]!.body).toContain("SerpApi has no searches left");
  expect(mails[1]!.body).toContain("$175 Houston");
});

test("explains a bad key without showing it", () => {
  const { ctx, mails } = setup({ http: () => [401, { error: "Invalid API key." }] });
  ctx.checkFares();
  expect(mails[0]!.subject).toBe("Flight check didn't work this time");
  expect(mails[0]!.body).toContain("Check SERPAPI_KEY");
  expect(mails[0]!.body).not.toContain("test-key");
});

test("treats no results as no flights, not a failure", () => {
  const { ctx, mails } = setup({ http: () => [200, { error: "Google Flights hasn't returned any results for this query." }] });
  ctx.checkFares();
  expect(mails[0]!.subject).toBe("No Orlando day trips found this time");
  expect(mails[0]!.body).toContain("No day trip found: Sat, Feb 6");
});

test("says so when every chosen date has passed", () => {
  const { ctx, mails, calls } = setup({ dates: ["2026-12-01"] });
  ctx.checkFares();
  expect(calls).toHaveLength(0);
  expect(mails[0]!.body).toContain("dates have passed");
});

test("start sends one email now and schedules three a day without doubling up", () => {
  const { ctx, mails, hours, triggers } = setup();
  ctx.start();
  expect(mails).toHaveLength(1);
  expect(hours).toEqual([7, 13, 20]);
  expect(triggers().map((t) => t.getHandlerFunction())).toEqual(["somethingElse"]);
});

test("start refuses to run without the key and address", () => {
  const { ctx, hours } = setup({ props: {} });
  expect(() => ctx.start()).toThrow(/SERPAPI_KEY/);
  expect(hours).toEqual([]);
});

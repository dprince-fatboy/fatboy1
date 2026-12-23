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
type Params = Record<string, string>;
type Opts = { out?: Answer; http?: (p: Params, n: number) => [number, object] | null; props?: Record<string, string>; today?: string; prices?: (date: string, p: Params) => number | null };
/** Every day costs $100 each way, apart from these. Jan 12 is a Tuesday, so it must be ignored. */
const usual = (date: string) => ({ "2027-01-09": 60, "2027-01-16": 70, "2027-01-11": 80, "2027-01-12": 5 })[date] ?? 100;
const HOUSTON = "/m/03l2n";
/** Like SerpApi's calendar, which takes one airport or city, not a list. */
const oneplace = (id: string) => /^([A-Z]{3}|\/m\/\w+)$/.test(id);
const isCalendar = (p: Params) => p.engine === "google_flights_calendar";
function setup(opts: Opts = {}) {
  const mails: Mail[] = [], calls: Params[] = [], hours: number[] = [];
  const props: Record<string, string> = opts.props ?? { SERPAPI_KEY: "test-key", SEND_TO: "her@example.com" };
  const clock = { today: opts.today ?? "2026-12-23" };
  let triggers = [{ getHandlerFunction: () => "checkFares" }, { getHandlerFunction: () => "somethingElse" }];
  const builder: any = { timeBased: () => builder, everyDays: () => builder, inTimezone: () => builder, nearMinute: () => builder, atHour: (h: number) => (hours.push(h), builder), create: () => {} };
  const ctx: any = {
    console: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props[k] ?? null, setProperty: (k: string, v: string) => { props[k] = v; } }) },
    Utilities: { formatDate: (_d: Date, _z: string, f: string) => (f === "yyyy-MM-dd" ? clock.today : "Wed 6:02 AM"), sleep() {} },
    MailApp: { sendEmail: (m: Mail) => mails.push(m) },
    ScriptApp: { getProjectTriggers: () => triggers, deleteTrigger: (t: any) => { triggers = triggers.filter((x) => x !== t); }, newTrigger: () => builder },
    UrlFetchApp: { fetch: (url: string) => {
      const p = Object.fromEntries(new URL(url).searchParams) as Params;
      calls.push(p);
      const bad = opts.http?.(p, calls.length);
      let body: object;
      if (isCalendar(p)) {
        const prices = [];
        for (let t = Date.parse(p.date_range_start!); t <= Date.parse(p.date_range_end!); t += 86400000) {
          const outbound_date = new Date(t).toISOString().slice(0, 10);
          const shreveport = [p.departure_id, p.arrival_id].includes("SHV");
          const price = opts.prices ? opts.prices(outbound_date, p) : usual(outbound_date) + (shreveport ? 150 : 0);
          if (price) prices.push({ outbound_date, price });
        }
        body = oneplace(p.departure_id!) && oneplace(p.arrival_id!) && prices.length ? { prices }
          : { error: "Google Flights Calendar hasn't returned any results for this query." };
      } else {
        const answer = p.departure_token ? BACK[p.departure_token] ?? {} : opts.out ?? OUT;
        body = { search_metadata: { google_flights_url: "https://www.google.com/travel/flights?tfs=x" }, ...JSON.parse(JSON.stringify(answer).replaceAll(D, p.outbound_date!)) };
      }
      return { getResponseCode: () => bad?.[0] ?? 200, getContentText: () => JSON.stringify(bad?.[1] ?? body) };
    } },
  };
  runInNewContext(readFileSync("flight-emails/Code.gs", "utf8") + "\nglobalThis.SETTINGS = SETTINGS;", ctx);
  return { ctx, mails, calls, hours, clock, triggers: () => triggers };
}
const daysOf = (calls: Params[]) => calls.filter((c) => !isCalendar(c) && !c.departure_token).map((c) => c.outbound_date);

test("prices the next month both ways, then fully checks the two cheapest Friday-to-Monday days", () => {
  const { ctx, calls } = setup();
  ctx.checkFares();
  const calendars = calls.filter(isCalendar);
  expect(calendars.map((c) => [c.departure_id, c.arrival_id])).toEqual([[HOUSTON, "MCO"], ["MCO", HOUSTON], ["SHV", "MCO"], ["MCO", "SHV"]]);
  expect(calendars[0]).toMatchObject({ type: "2", date_range_start: "2026-12-24", date_range_end: "2027-01-22" });
  expect(daysOf(calls)).toEqual(["2027-01-09", "2027-01-16"]);
});

test("finds a day trip that leaves time in Orlando and returns to the same airport", () => {
  const { ctx, mails, calls } = setup();
  ctx.checkFares();
  expect(mails).toHaveLength(1);
  expect(mails[0]!.to).toBe("her@example.com");
  expect(mails[0]!.subject).toBe("$175 Houston to Orlando and back, Sat, Jan 9");
  expect(mails[0]!.body).toContain("Go: IAH 6:25 AM to MCO 9:51 AM, Frontier, nonstop");
  expect(mails[0]!.body).toContain("Back: MCO 9:48 PM to IAH 11:41 PM, Frontier, nonstop");
  expect(mails[0]!.body).toContain("11 hr 57 min in Orlando");
  expect(calls.find((c) => c.engine === "google_flights")).toMatchObject({ type: "1", outbound_date: "2027-01-09", return_date: "2027-01-09" });
});

test("lists the rest of the month as rough prices, Friday to Monday only", () => {
  const { ctx, mails } = setup();
  ctx.checkFares();
  const rest = mails[0]!.body.split("Other days")[1]!;
  expect(rest).toContain("Fri, Jan 8: Houston about $200, Shreveport about $500");
  expect(rest).not.toContain("Sat, Jan 9");
  expect(rest).not.toMatch(/(Tue|Wed|Thu), /);
  // Dec 24 to Jan 22 has 5 Fridays, 4 Saturdays, 4 Sundays and 4 Mondays; two were fully checked.
  expect(rest.match(/Houston about \$/g)).toHaveLength(15);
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

test("retries a failed search", () => {
  const { ctx, mails } = setup({ http: (_d, n) => (n === 1 ? [503, {}] : null) });
  ctx.checkFares();
  expect(mails[0]!.subject).toContain("$175 Houston");
});

test("explains a bad key without showing it", () => {
  const { ctx, mails } = setup({ http: () => [401, { error: "Invalid API key." }] });
  ctx.checkFares();
  expect(mails[0]!.subject).toBe("Flight check didn't work this time");
  expect(mails[0]!.body).toContain("Check SERPAPI_KEY");
  expect(mails[0]!.body).not.toContain("test-key");
});

test("start refuses to run without the key and address", () => {
  const { ctx, hours } = setup({ props: {} });
  expect(() => ctx.start()).toThrow(/SERPAPI_KEY/);
  expect(hours).toEqual([]);
});

test("says which day it couldn't check, and keeps the others", () => {
  const { ctx, mails } = setup({ http: (p) => (p.outbound_date === "2027-01-09" ? [503, {}] : null) });
  ctx.checkFares();
  expect(mails[0]!.subject).toContain("Sat, Jan 16");
  expect(mails[0]!.body).toContain("Couldn't check: Sat, Jan 9");
});

test("explains when the searches run out, and keeps what it already found", () => {
  const { ctx, mails } = setup({ http: (_p, n) => (n > 6 ? [429, { error: "Your account has run out of searches." }] : null) });
  ctx.checkFares();
  expect(mails[0]!.subject).toContain("$175 Houston");
  expect(mails[0]!.body).toContain("SerpApi has no searches left");
});

test("passes on SerpApi's reason when the month's prices fail", () => {
  const { ctx, mails } = setup({ http: (p) => (isCalendar(p) ? [400, { error: "Unsupported value." }] : null) });
  ctx.checkFares();
  expect(mails[0]!.subject).toBe("Flight check didn't work this time");
  expect(mails[0]!.body).toContain("Unsupported value.");
});

test("stays well inside 250 searches a month by reusing Shreveport's prices every other morning", () => {
  const { ctx, calls, clock, mails } = setup();
  const perDay: number[] = [];
  for (let day = 0; day < 31; day++) {
    clock.today = new Date(Date.UTC(2026, 11, 23 + day)).toISOString().slice(0, 10);
    const before = calls.length;
    ctx.checkFares();
    perDay.push(calls.length - before);
  }
  expect(perDay.slice(0, 4)).toEqual([8, 6, 8, 6]);
  expect(calls.length).toBe(218);
  expect(mails[1]!.body).toContain("Shreveport about $");
});

test("carries on with one city when the other has no month prices, and says so", () => {
  const { ctx, mails } = setup({ prices: (_d, p) => ([p.departure_id, p.arrival_id].includes("SHV") ? null : 100) });
  ctx.checkFares();
  expect(mails[0]!.subject).toContain("$175 Houston");
  expect(mails[0]!.body).toContain("No month prices for Shreveport");
});

test("when neither city has month prices, says what SerpApi said instead of blaming Google", () => {
  const { ctx, mails } = setup({ prices: () => null });
  ctx.checkFares();
  expect(mails[0]!.subject).toBe("Flight check didn't work this time");
  expect(mails[0]!.body).toContain("No month prices for Houston: Google Flights Calendar hasn't returned any results");
});

test("treats no results as no flights, not a failure", () => {
  const { ctx, mails } = setup({ http: (p) => (isCalendar(p) ? null : [200, { error: "Google Flights hasn't returned any results for this query." }]) });
  ctx.checkFares();
  expect(mails[0]!.subject).toBe("No Orlando day trips found this time");
  expect(mails[0]!.body).toContain("No day trip found: Sat, Jan 9");
});

test("start sends one email now and schedules 6 AM without doubling up", () => {
  const { ctx, mails, hours, triggers } = setup();
  ctx.start();
  expect(mails).toHaveLength(1);
  expect(hours).toEqual([6]);
  expect(triggers().map((t) => t.getHandlerFunction())).toEqual(["somethingElse"]);
});

test("running it twice in a day doesn't search Shreveport's month twice", () => {
  const { ctx, calls } = setup();
  ctx.checkFares();
  ctx.checkFares();
  expect(calls).toHaveLength(14);
});

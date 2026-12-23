// @ts-expect-error The project has no Node types; this test only needs these two.
import { readFileSync } from "node:fs";
// @ts-expect-error Same.
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

// Trimmed from real Google Flights answers for Saturday 2027-02-06.
type Leg = [airline: string, num: string, from: string, dep: string, to: string, arr: string];
const D = "2027-02-06";
const flight = (amount: number, carryOn: number, ...legs: Leg[]) => ({
  price: { amount, currency: "USD" }, bags_included: { carry_on: carryOn, checked: 0 }, cabin_matches_request: true,
  origin: legs[0]![2], destination: legs.at(-1)![4], stops: legs.length - 1,
  segments: legs.map(([airline_name, flight_number, origin, dep, destination, arr]) => ({
    airline_name, flight_number, origin, destination,
    departure_local: `${D}T${dep}:00`, arrival_local: arr.includes("T") ? arr : `${D}T${arr}:00`,
  })),
  selection: legs.map(([airline, flight_number, origin, , destination]) => ({ airline, flight_number, origin, destination, departure_date: D })),
});
const HOU = "/m/03l2n", DAL = "/m/0f2rq";
const FARES: Record<string, ReturnType<typeof flight>[]> = {
  [`${HOU}>MCO`]: [
    flight(33, 0, ["Frontier", "2418", "IAH", "21:22", "MCO", "2027-02-07T00:46:00"]),
    flight(62, 0, ["Frontier", "1418", "IAH", "13:44", "MCO", "17:11"]),
    flight(84, 0, ["Frontier", "2030", "IAH", "06:25", "MCO", "09:51"]),
  ],
  [`MCO>${HOU}`]: [
    flight(33, 0, ["Frontier", "1417", "MCO", "10:58", "IAH", "12:59"]),
    flight(62, 0, ["Frontier", "3469", "MCO", "21:48", "IAH", "23:41"]),
  ],
  [`${DAL}>MCO`]: [flight(19, 0, ["Frontier", "1482", "DFW", "07:15", "MCO", "10:59"])],
  [`MCO>${DAL}`]: [
    flight(19, 0, ["Frontier", "4017", "MCO", "07:38", "DFW", "10:02"]),
    flight(59, 1, ["Southwest", "2504", "MCO", "18:25", "DAL", "20:30"]),
    flight(65, 0, ["Frontier", "2885", "MCO", "20:37", "DFW", "22:55"]),
  ],
  "SHV>MCO": [
    flight(353, 1, ["American", "6192", "SHV", "08:10", "CLT", "11:35"], ["American", "2461", "CLT", "14:11", "MCO", "16:00"]),
    flight(436, 1, ["American", "6200", "SHV", "07:06", "DFW", "08:40"], ["American", "1737", "DFW", "09:35", "MCO", "13:13"]),
  ],
  "SHV back": [
    flight(436, 1, ["American", "981", "MCO", "16:59", "DFW", "19:15"], ["American", "6199", "DFW", "20:54", "SHV", "21:58"]),
    flight(442, 1, ["American", "2221", "MCO", "17:44", "DFW", "20:00"], ["American", "6199", "DFW", "20:54", "SHV", "21:58"]),
  ],
};

type Call = { options: Record<string, any> };
type Mail = { to: string; subject: string; htmlBody: string; body: string };
function setup(opts: { fail?: (key: string, attempt: number) => boolean; http?: [number, string]; dates?: string[]; props?: Record<string, string> } = {}) {
  const mails: Mail[] = [], calls: Call[] = [], hours: number[] = [], attempts: Record<string, number> = {};
  let triggers = [{ getHandlerFunction: () => "checkFares" }, { getHandlerFunction: () => "somethingElse" }];
  const builder: any = { timeBased: () => builder, everyDays: () => builder, inTimezone: () => builder, nearMinute: () => builder, atHour: (h: number) => (hours.push(h), builder), create: () => {} };
  const ctx: any = {
    console, Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => (opts.props ?? { FIRECRAWL_KEY: "fc-test", SEND_TO: "her@example.com" })[k] ?? null }) },
    Utilities: { formatDate: () => "2026-12-23", sleep() {} },
    MailApp: { sendEmail: (m: Mail) => mails.push(m) },
    ScriptApp: { getProjectTriggers: () => triggers, deleteTrigger: (t: any) => { triggers = triggers.filter((x) => x !== t); }, newTrigger: () => builder },
    UrlFetchApp: {
      fetch: (_url: string, req: any) => {
        if (opts.http) return { getResponseCode: () => opts.http![0], getContentText: () => opts.http![1] };
        const batch: Call[] = JSON.parse(req.payload).alexandria;
        const alexandria = batch.map((c) => {
          calls.push(c);
          const o = c.options, key = o.selected_outbound ? "SHV back" : `${o.origin}>${o.destination}`;
          const id = key + o.departure_date;
          attempts[id] = (attempts[id] ?? 0) + 1;
          return opts.fail?.(key, attempts[id]!) ? { error: { code: "provider_error" } }
            : { data: { flights: JSON.parse(JSON.stringify(FARES[key]!).replaceAll(D, o.departure_date)), search_url: "https://www.google.com/travel/flights?tfs=x" } };
        });
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ success: true, data: { alexandria } }) };
      },
    },
  };
  runInNewContext(readFileSync("flight-emails/Code.gs", "utf8") + "\nglobalThis.SETTINGS = SETTINGS;", ctx);
  ctx.SETTINGS.DATES = opts.dates ?? [D];
  return { ctx, mails, calls, hours, triggers: () => triggers };
}

test("puts the cheapest real day trip at the top, then the other cities by price", () => {
  const { ctx, mails, calls } = setup();
  ctx.checkFares();
  expect(mails).toHaveLength(1);
  expect(mails[0]!.to).toBe("her@example.com");
  // $19 + $65, not the $59 Southwest flight home, which lands at the other Dallas airport.
  expect(mails[0]!.subject).toBe("$84 Dallas to Orlando and back, Sat, Feb 6");
  const body = mails[0]!.body;
  expect([...body.matchAll(/^\$(\d+) /gm)].map((m) => Number(m[1]))).toEqual([84, 124, 442]);
  expect(body).toContain("9 hr 38 min in Orlando");
  expect(calls).toHaveLength(6);
});

test("retries a failed search", () => {
  const { ctx, mails } = setup({ fail: (_k, n) => n === 1 });
  ctx.checkFares();
  expect(mails[0]!.subject).toContain("$84 Dallas");
  expect(mails[0]!.body).not.toContain("Couldn't check");
});

test("names a city it couldn't check, and doesn't call it no flights", () => {
  const { ctx, mails } = setup({ fail: (k) => k.includes(DAL) });
  ctx.checkFares();
  expect(mails[0]!.subject).toContain("$124 Houston");
  expect(mails[0]!.body).toContain("Couldn't check: Dallas (Sat, Feb 6)");
});

test("says when a city has no flights that work for a day trip", () => {
  const { ctx, mails } = setup();
  ctx.SETTINGS.HOURS_IN_ORLANDO = 6;
  ctx.checkFares();
  expect(mails[0]!.body).toContain("No day trip found: Shreveport (Sat, Feb 6)");
});

test("explains when the credits run out", () => {
  const { ctx, mails } = setup({ http: [402, "{}"] });
  ctx.checkFares();
  expect(mails[0]!.subject).toBe("Flight check didn't work this time");
  expect(mails[0]!.body).toContain("out of credits");
});

test("uses the next Saturdays when no dates are given", () => {
  const { ctx, calls } = setup({ dates: [] });
  ctx.checkFares();
  expect([...new Set(calls.map((c) => c.options.departure_date))]).toEqual(["2027-01-09", "2027-01-16", "2027-01-23", "2027-01-30"]);
});

test("skips dates that have passed and says so when none are left", () => {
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
  expect(() => ctx.start()).toThrow(/FIRECRAWL_KEY/);
  expect(hours).toEqual([]);
});

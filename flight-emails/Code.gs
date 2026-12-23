// Emails the cheapest same-day round trips from Houston or Shreveport to Orlando,
// every morning, for the month ahead. Runs in Google Apps Script. Setup steps are in README.md.

const SETTINGS = {
  // How far ahead to look, starting tomorrow.
  DAYS_AHEAD: 30,
  // Days of the week to consider: 0 is Sunday, 5 is Friday.
  WEEKDAYS: [5, 6, 0, 1],
  // How many of the cheapest days get their flight times checked. Each uses two
  // searches a morning. More than 2 won't fit SerpApi's free plan.
  DAYS_TO_CHECK: 2,
  // Least time between landing in Orlando and taking off again.
  HOURS_IN_ORLANDO: 4,
  TRAVELERS: 1,
  // Hours of the day to send, Central time. Google sends within about 15 minutes of each.
  SEND_AT: [6],
};

const TIME_ZONE = "America/Chicago";
const CITIES = [
  // The month calendar takes one airport or city per search; this is Google's code for Houston.
  { name: "Houston", airports: ["IAH", "HOU"], calendarId: "/m/03l2n", refreshDays: 1 },
  // Every other day, to save searches.
  { name: "Shreveport", airports: ["SHV"], calendarId: "SHV", refreshDays: 2 },
];
const ORLANDO = "MCO";
// Flights out have to land early enough to spend HOURS_IN_ORLANDO before this.
// Connections home to Shreveport stop leaving around then.
const LAST_FLIGHT_HOME = "18:30";
const TRIES = 3;

/** Run this once: sends the first email and schedules the rest. Safe to run again. */
function start() {
  readSecrets();
  checkFares();
  stop();
  SETTINGS.SEND_AT.forEach((hour) =>
    ScriptApp.newTrigger("checkFares").timeBased().everyDays(1).atHour(hour).nearMinute(0).inTimezone(TIME_ZONE).create());
}

/** Run this to stop the emails. */
function stop() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "checkFares")
    .forEach((t) => ScriptApp.deleteTrigger(t));
}

function checkFares() {
  const { key, to } = readSecrets();
  let mail;
  try {
    mail = writeEmail(findTrips(Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd"), key));
  } catch (e) {
    mail = problemEmail(e.message);
  }
  MailApp.sendEmail({ to, name: "Orlando flight watch", ...mail });
}

function readSecrets() {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty("SERPAPI_KEY"), to = props.getProperty("SEND_TO");
  if (!key || !to) throw new Error("Add SERPAPI_KEY and SEND_TO under Project Settings, Script Properties, then run start again.");
  return { key: key.trim(), to: to.trim() };
}

// ---- Finding trips ----

/** Prices the whole month roughly, then checks real flights on the cheapest days. */
function findTrips(today, key) {
  const { month, notes } = roughPrices(today, key);
  const days = [], failed = [];
  let problem = "";
  for (const { date } of month.slice(0, SETTINGS.DAYS_TO_CHECK)) {
    try {
      days.push({ date, ...findTrip(date, key) });
    } catch (e) {
      if (e.stop) { problem = e.message; break; }
      console.log(`${date}: ${e.message}`);
      failed.push(date);
    }
  }
  const done = [...days.map((d) => d.date), ...failed];
  return { days, failed, problem, notes, rest: month.filter((d) => !done.includes(d.date)).sort((a, b) => (a.date < b.date ? -1 : 1)) };
}

/** Each day's rough price from each city, cheapest day first, and notes on any city that had none. */
function roughPrices(today, key) {
  const notes = [], byDate = {};
  for (const city of CITIES) {
    try {
      const prices = monthPrices(city, today, key);
      for (const date of Object.keys(prices)) {
        if (date > today && SETTINGS.WEEKDAYS.includes(new Date(date + "T00:00:00Z").getUTCDay()))
          (byDate[date] = byDate[date] || []).push({ city: city.name, price: prices[date] });
      }
    } catch (e) {
      if (e.stop) throw e;
      notes.push(`No month prices for ${city.name}: ${e.message}`);
    }
  }
  const month = Object.keys(byDate).map((date) => ({ date, cities: byDate[date], price: Math.min(...byDate[date].map((c) => c.price)) }));
  if (!month.length) throw new Error(notes.join("\n") || "SerpApi had no prices for these days of the week.");
  return { notes, month: month.sort((a, b) => a.price - b.price || (a.date < b.date ? -1 : 1)) };
}

/** The cheapest flight out plus the cheapest flight home for each day. Ignores flight times. */
function monthPrices(city, today, key) {
  const props = PropertiesService.getScriptProperties(), name = "month:" + city.name;
  const saved = JSON.parse(props.getProperty(name) || "null");
  if (saved && saved.on > addDays(today, -city.refreshDays)) return saved.prices;

  const range = {
    engine: "google_flights_calendar", type: 2, date_range_start: addDays(today, 1), date_range_end: addDays(today, SETTINGS.DAYS_AHEAD),
    adults: SETTINGS.TRAVELERS, currency: "USD", hl: "en", gl: "us",
  };
  const out = pricesByDate({ ...range, departure_id: city.calendarId, arrival_id: ORLANDO }, key);
  const back = pricesByDate({ ...range, departure_id: ORLANDO, arrival_id: city.calendarId }, key);
  const prices = {};
  for (const date of Object.keys(out)) if (back[date]) prices[date] = out[date] + back[date];
  if (city.refreshDays > 1) props.setProperty(name, JSON.stringify({ on: today, prices }));
  return prices;
}

function pricesByDate(params, key) {
  const body = ask(params, key);
  const priced = (body.prices || []).filter((d) => d.price > 0);
  if (!priced.length) throw new Error(body.error || `SerpApi's answer had no prices in it. It had: ${Object.keys(body).join(", ")}.`);
  return Object.fromEntries(priced.map((d) => [d.outbound_date, d.price]));
}

const addDays = (date, n) => new Date(Date.parse(date + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

/** The cheapest day trip on a date, and what the other city starts at. Uses two searches. */
function findTrip(date, key) {
  const params = {
    engine: "google_flights", type: 1, departure_id: CITIES.flatMap((c) => c.airports).join(","), arrival_id: ORLANDO,
    outbound_date: date, return_date: date, adults: SETTINGS.TRAVELERS, currency: "USD", hl: "en", gl: "us",
  };
  const out = search(params, key);
  const cutoff = `${date}T${LAST_FLIGHT_HOME}`;
  // Prices here are for the round trip with the cheapest flight home, whatever time that leaves.
  const early = out.flights
    .filter((f) => f.token && sameDay(f, date) && f.to === ORLANDO && minutesBetween(f.lands, cutoff) >= SETTINGS.HOURS_IN_ORLANDO * 60)
    .sort((a, b) => a.price - b.price || (a.lands < b.lands ? -1 : 1));
  const pick = early[0];
  const others = CITIES.filter((c) => !pick || !c.airports.includes(pick.from)).map((c) => {
    const f = early.find((e) => c.airports.includes(e.from));
    return { city: c.name, flight: f ? trim(f) : null };
  });
  if (!pick) return { trip: null, others };

  const back = search({ ...params, departure_token: pick.token }, key);
  const home = back.flights
    // Come home to the airport the car is parked at.
    .filter((f) => sameDay(f, date) && f.to === pick.from && minutesBetween(pick.lands, f.leaves) >= SETTINGS.HOURS_IN_ORLANDO * 60)
    .sort((a, b) => a.price - b.price || (a.leaves > b.leaves ? -1 : 1))[0];
  const trip = home && {
    city: CITIES.find((c) => c.airports.includes(pick.from)).name, price: home.price, out: trim(pick), back: trim(home),
    minutes: minutesBetween(pick.lands, home.leaves), url: back.url || out.url,
  };
  return { trip: trip || null, others };
}

const trim = ({ token, ...rest }) => rest;
const sameDay = (f, date) => f.leaves.startsWith(date) && f.lands.startsWith(date);
/** Both times are on Orlando's clock, so they can be subtracted directly. */
const minutesBetween = (a, b) => (Date.parse(b + ":00Z") - Date.parse(a + ":00Z")) / 60000;

function search(params, key) {
  const body = ask(params, key);
  return {
    flights: [...(body.best_flights || []), ...(body.other_flights || [])].map(readFlight).filter(Boolean),
    url: (body.search_metadata || {}).google_flights_url || "",
  };
}

function ask(params, key) {
  const url = "https://serpapi.com/search.json?" +
    Object.entries({ ...params, api_key: key }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  let problem = "";
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (attempt) Utilities.sleep(5000);
    let code, body;
    try {
      const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      code = res.getResponseCode();
      body = JSON.parse(res.getContentText());
    } catch (e) {
      // The message can include the address, which has the key in it.
      problem = String(e.message).split(key).join("[key]");
      continue;
    }
    const error = String(body.error || "");
    // These won't fix themselves, so stop and say what to do.
    if (code === 401) throw stopError("SerpApi didn't accept the key. Check SERPAPI_KEY in Script Properties.");
    if (code === 429 && /run out/i.test(error))
      throw stopError("SerpApi has no searches left. The free ones come back each month, or you can move to a paid plan.");
    if (code === 200 && (!error || /any results/i.test(error))) return body;
    problem = `SerpApi answered ${code}: ${error.slice(0, 200)}`;
  }
  throw new Error(problem);
}

const stopError = (message) => Object.assign(new Error(message), { stop: true });

/** Keeps only what the email needs; null if a price or time is missing. */
function readFlight(f) {
  const legs = f.flights || [];
  if (!legs.length || !(f.price > 0)) return null;
  const first = legs[0].departure_airport, last = legs[legs.length - 1].arrival_airport;
  const leaves = readTime(first.time), lands = readTime(last.time);
  if (!leaves || !lands) return null;
  return {
    price: f.price, token: f.departure_token || "", from: first.id, to: last.id, leaves, lands,
    airlines: [...new Set(legs.map((l) => l.airline))].join(" and "), stops: legs.length - 1,
  };
}

/** "2027-02-06 7:15" becomes "2027-02-06T07:15". */
function readTime(text) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/.exec(text || "");
  return m && `${m[1]}T${m[2].padStart(2, "0")}:${m[3]}`;
}

// ---- Writing the email ----

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (n) => "$" + Math.round(n);
function niceDate(date) {
  const d = new Date(date + "T00:00:00Z");
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]}, ` +
    `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${d.getUTCDate()}`;
}
function clock(time) {
  const h = Number(time.slice(11, 13));
  return `${h % 12 || 12}:${time.slice(14, 16)} ${h < 12 ? "AM" : "PM"}`;
}
const duration = (min) => `${Math.floor(min / 60)} hr${min % 60 ? ` ${min % 60} min` : ""}`;
const stops = (n) => (n === 0 ? "nonstop" : n === 1 ? "1 stop" : `${n} stops`);
const legText = (f) => `${f.from} ${clock(f.leaves)} to ${f.to} ${clock(f.lands)}, ${f.airlines}, ${stops(f.stops)}`;
const otherText = ({ city, flight }) => (flight
  ? `${city}: from ${money(flight.price)}, leaving ${clock(flight.leaves)} (flight home not checked)`
  : `${city}: none shown`);

function describe({ date, trip, others }) {
  return {
    title: `${trip.city}, ${niceDate(date)}`,
    lines: ["Go: " + legText(trip.out), "Back: " + legText(trip.back)],
    notes: [`${duration(trip.minutes)} in Orlando.`, ...others.map(otherText)],
    url: /^https:\/\/www\.google\.com\//.test(trip.url) ? trip.url : "https://www.google.com/travel/flights",
  };
}

function writeEmail({ days, failed, problem, notes, rest }) {
  const found = days.filter((d) => d.trip).sort((a, b) => a.trip.price - b.trip.price || b.trip.minutes - a.trip.minutes);
  const none = days.filter((d) => !d.trip);

  const others = rest.map((d) => `${niceDate(d.date)}: ${d.cities.map((c) => `${c.city} about ${money(c.price)}`).join(", ")}`);
  const othersTitle = "Other days in the next month (rough prices, flight times not checked)";
  const footnotes = [
    problem,
    ...notes,
    failed.length ? `Couldn't check: ${failed.map(niceDate).join("; ")}.` : "",
    ...none.map((d) => `No day trip found: ${niceDate(d.date)}. ${d.others.filter((o) => o.flight).map(otherText).join(". ")}`.trim()),
    `Prices are the total there and back for ${SETTINGS.TRAVELERS === 1 ? "one adult" : SETTINGS.TRAVELERS + " adults"}, from Google Flights, ` +
      `checked ${Utilities.formatDate(new Date(), TIME_ZONE, "EEE h:mm a")} Central. Bags may cost extra. Prices can change before you book.`,
  ].filter(Boolean);

  const card = (day, first) => {
    const d = describe(day);
    return `<div style="padding:${first ? 20 : 16}px;margin:0 0 12px;border:${first ? "2px solid #14723b" : "1px solid #d5d9dd"};border-radius:10px">` +
      (first ? `<div style="color:#14723b;font-weight:bold;margin-bottom:4px">Cheapest found</div>` : "") +
      `<div style="font-size:${first ? 36 : 22}px;font-weight:bold;line-height:1.2">${money(day.trip.price)}</div>` +
      `<div style="font-size:${first ? 18 : 16}px;font-weight:bold;margin:2px 0 8px">${esc(d.title)}</div>` +
      d.lines.map((l) => `<div>${esc(l)}</div>`).join("") +
      `<div style="color:#555;margin:6px 0 10px">${d.notes.map(esc).join("<br>")}</div>` +
      `<a href="${esc(d.url)}" style="color:#0b57d0">See these flights</a></div>`;
  };
  const top = found[0];
  return {
    subject: top ? `${money(top.trip.price)} ${top.trip.city} to Orlando and back, ${niceDate(top.date)}` : "No Orlando day trips found this time",
    htmlBody: wrap(found.map((d, i) => card(d, i === 0)).join("") +
      (others.length ? `<p style="font-weight:bold;margin:20px 0 4px">${othersTitle}</p><div>${others.map(esc).join("<br>")}</div>` : "") +
      footnotes.map((n) => `<p style="color:#555;font-size:13px;margin:12px 0">${esc(n)}</p>`).join("")),
    body: [
      ...found.map((day) => {
        const d = describe(day);
        return [`${money(day.trip.price)} ${d.title}`, ...d.lines, ...d.notes, `See these flights: ${d.url}`].join("\n");
      }),
      ...(others.length ? [[othersTitle, ...others].join("\n")] : []),
      ...footnotes,
    ].join("\n\n"),
  };
}

const wrap = (html) => `<div style="max-width:560px;font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f1f1f">${html}</div>`;
const simpleEmail = (subject, lines) => ({ subject, body: lines.join("\n\n"), htmlBody: wrap(lines.map((l) => `<p>${esc(l)}</p>`).join("")) });
const problemEmail = (message) => simpleEmail("Flight check didn't work this time", [message]);

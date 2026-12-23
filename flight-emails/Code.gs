// Emails the cheapest same-day round trips from Houston or Shreveport to Orlando,
// three times a day. Runs in Google Apps Script. Setup steps are in README.md.

const SETTINGS = {
  // Days to check, such as ["2027-02-05", "2027-02-06"]. Leave empty to use Friday
  // through Monday of the first weekend that is at least DAYS_AHEAD days away.
  DATES: [],
  DAYS_AHEAD: 14,
  // Days checked fresh for each email; the rest show their last price. 1 fits
  // SerpApi's free plan. 4 checks every day every time, and needs a paid plan.
  DAYS_PER_EMAIL: 1,
  // Least time between landing in Orlando and taking off again.
  HOURS_IN_ORLANDO: 4,
  TRAVELERS: 1,
  // Hours of the day to send, Central time. Google sends within about 15 minutes of each.
  SEND_AT: [7, 13, 20],
};

const TIME_ZONE = "America/Chicago";
const CITIES = [
  { name: "Houston", airports: ["IAH", "HOU"] },
  { name: "Shreveport", airports: ["SHV"] },
];
const ORLANDO = "MCO";
// Flights out have to land early enough to spend HOURS_IN_ORLANDO before this.
// Connections home to Shreveport stop leaving around then.
const LAST_FLIGHT_HOME = "18:30";
const TRIES = 3;
const SAVED = "day:";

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
  const dates = datesToCheck(Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd"));
  let mail;
  if (!dates.length) {
    mail = problemEmail("All of the chosen dates have passed. Add new ones to DATES in the script.");
  } else {
    const saved = loadSaved(dates);
    const { failed, problem } = refresh(dates, saved, key);
    mail = writeEmail(dates.filter((d) => saved[d]).map((d) => saved[d]), failed, problem);
  }
  MailApp.sendEmail({ to, name: "Orlando flight watch", ...mail });
}

function readSecrets() {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty("SERPAPI_KEY"), to = props.getProperty("SEND_TO");
  if (!key || !to) throw new Error("Add SERPAPI_KEY and SEND_TO under Project Settings, Script Properties, then run start again.");
  return { key: key.trim(), to: to.trim() };
}

function datesToCheck(today) {
  if (SETTINGS.DATES.length) return SETTINGS.DATES.filter((d) => d > today).sort();
  const day = new Date(today + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + SETTINGS.DAYS_AHEAD);
  day.setUTCDate(day.getUTCDate() + ((5 - day.getUTCDay() + 7) % 7));
  return [0, 1, 2, 3].map((i) => new Date(day.getTime() + i * 86400000).toISOString().slice(0, 10));
}

// ---- Remembering prices between emails ----

function now() { return Date.now(); }

function loadSaved(dates) {
  const props = PropertiesService.getScriptProperties(), all = props.getProperties(), saved = {};
  for (const name of Object.keys(all)) {
    if (!name.startsWith(SAVED)) continue;
    const date = name.slice(SAVED.length);
    if (dates.includes(date)) saved[date] = JSON.parse(all[name]);
    else props.deleteProperty(name);
  }
  return saved;
}

/** Checks every day that has no price yet, or else the ones checked longest ago. */
function refresh(dates, saved, key) {
  const missing = dates.filter((d) => !saved[d]);
  const oldest = dates.filter((d) => saved[d]).sort((a, b) => saved[a].at - saved[b].at);
  const due = [...missing, ...oldest].slice(0, Math.max(missing.length, SETTINGS.DAYS_PER_EMAIL));
  const failed = [];
  for (const date of due) {
    try {
      const found = { date, at: now(), checked: Utilities.formatDate(new Date(), TIME_ZONE, "EEE h:mm a"), ...findTrip(date, key) };
      saved[date] = found;
      PropertiesService.getScriptProperties().setProperty(SAVED + date, JSON.stringify(found));
    } catch (e) {
      if (e.stop) return { failed: [], problem: e.message };
      console.log(`${date}: ${e.message}`);
      failed.push(date);
    }
  }
  return { failed, problem: "" };
}

// ---- Finding trips ----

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
    if (code === 200 && (!error || /any results/i.test(error)))
      return {
        flights: [...(body.best_flights || []), ...(body.other_flights || [])].map(readFlight).filter(Boolean),
        url: (body.search_metadata || {}).google_flights_url || "",
      };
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

function describe({ date, checked, trip, others }) {
  return {
    title: `${trip.city}, ${niceDate(date)}`,
    lines: ["Go: " + legText(trip.out), "Back: " + legText(trip.back)],
    notes: [`${duration(trip.minutes)} in Orlando. Checked ${checked}.`, ...others.map(otherText)],
    url: /^https:\/\/www\.google\.com\//.test(trip.url) ? trip.url : "https://www.google.com/travel/flights",
  };
}

function writeEmail(days, failed, problem) {
  const found = days.filter((d) => d.trip).sort((a, b) => a.trip.price - b.trip.price || b.trip.minutes - a.trip.minutes);
  const none = days.filter((d) => !d.trip);
  if (!days.length) return problemEmail(problem || "Google Flights didn't answer. The next check will try again.");

  const footnotes = [
    problem,
    failed.length ? `Couldn't check this time: ${failed.map(niceDate).join("; ")}.` : "",
    ...none.map((d) => `No day trip found: ${niceDate(d.date)}. ${d.others.filter((o) => o.flight).map(otherText).join(". ")}`.trim()),
    `Prices are the total there and back for ${SETTINGS.TRAVELERS === 1 ? "one adult" : SETTINGS.TRAVELERS + " adults"}, from Google Flights. ` +
      "Bags may cost extra. Times are Central for the checks and local for the flights. Prices can change before you book.",
  ].filter(Boolean);
  if (!found.length) return simpleEmail("No Orlando day trips found this time", footnotes);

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
    subject: `${money(top.trip.price)} ${top.trip.city} to Orlando and back, ${niceDate(top.date)}`,
    htmlBody: wrap(found.map((d, i) => card(d, i === 0)).join("") +
      footnotes.map((n) => `<p style="color:#555;font-size:13px;margin:8px 0">${esc(n)}</p>`).join("")),
    body: found.map((day) => {
      const d = describe(day);
      return [`${money(day.trip.price)} ${d.title}`, ...d.lines, ...d.notes, `See these flights: ${d.url}`].join("\n");
    }).concat(footnotes).join("\n\n"),
  };
}

const wrap = (html) => `<div style="max-width:560px;font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f1f1f">${html}</div>`;
const simpleEmail = (subject, lines) => ({ subject, body: lines.join("\n\n"), htmlBody: wrap(lines.map((l) => `<p>${esc(l)}</p>`).join("")) });
const problemEmail = (message) => simpleEmail("Flight check didn't work this time", [message]);

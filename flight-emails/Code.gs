// Emails the cheapest same-day round trips to Orlando, three times a day.
// Runs in Google Apps Script. Setup steps are in README.md.

const SETTINGS = {
  // Days to check, such as ["2027-02-06", "2027-02-13"]. Leave empty to use upcoming Saturdays.
  DATES: [],
  // With no dates above: how many Saturdays, starting how many days from now.
  SATURDAYS: 4,
  DAYS_AHEAD: 14,
  // Least time between landing in Orlando and taking off again.
  HOURS_IN_ORLANDO: 4,
  TRAVELERS: 1,
  // Hours of the day to send, Central time. Google sends within about 15 minutes of each.
  SEND_AT: [7, 13, 20],
};

const TIME_ZONE = "America/Chicago";
// The codes for Houston and Dallas are Google's, and cover both airports in each city.
const CITIES = [
  { name: "Houston", id: "/m/03l2n" },
  { name: "Dallas", id: "/m/0f2rq" },
  // Two one-way tickets cost far more than a round trip from here.
  { name: "Shreveport", id: "SHV", roundTrip: true },
];
const ORLANDO = "MCO";
// Flights home from Orlando to Shreveport stop leaving around this time.
const LAST_CONNECTION_HOME = "18:30";
const TRIES = 3;
const SEARCHES_PER_REQUEST = 5;

/** Run this once: sends the first email and schedules the rest. Safe to run again. */
function start() {
  readSecrets();
  checkFares();
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "checkFares")
    .forEach((t) => ScriptApp.deleteTrigger(t));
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
    const dates = datesToCheck(Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd"));
    if (!dates.length) throw new Error("All of the chosen dates have passed. Add new ones to DATES in the script.");
    mail = writeEmail(findTrips(dates, key));
  } catch (e) {
    mail = problemEmail(e.message);
  }
  MailApp.sendEmail({ to, name: "Orlando flight watch", ...mail });
}

function readSecrets() {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty("FIRECRAWL_KEY"), to = props.getProperty("SEND_TO");
  if (!key || !to) throw new Error("Add FIRECRAWL_KEY and SEND_TO under Project Settings, Script Properties, then run start again.");
  return { key: key.trim(), to: to.trim() };
}

function datesToCheck(today) {
  if (SETTINGS.DATES.length) return SETTINGS.DATES.filter((d) => d > today).sort();
  const day = new Date(today + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + SETTINGS.DAYS_AHEAD);
  day.setUTCDate(day.getUTCDate() + ((6 - day.getUTCDay() + 7) % 7));
  return Array.from({ length: SETTINGS.SATURDAYS }, (_, i) =>
    new Date(day.getTime() + i * 7 * 86400000).toISOString().slice(0, 10));
}

// ---- Finding trips ----

/** The cheapest day trip for each city and date, cheapest first, plus what had none and what failed. */
function findTrips(dates, key) {
  const jobs = dates.flatMap((date) => CITIES.map((city) => ({ city, date })));
  const first = search(jobs.flatMap(({ city, date }) => city.roundTrip
    ? [{ origin: city.id, destination: ORLANDO, departure_date: date, return_date: date }]
    : [{ origin: city.id, destination: ORLANDO, departure_date: date },
       { origin: ORLANDO, destination: city.id, departure_date: date }]), key);

  let at = 0;
  for (const job of jobs) {
    job.out = first[at++];
    if (!job.city.roundTrip) job.back = first[at++];
  }

  // A round trip's full price needs a second search, for the flights home that go with one flight out.
  const pairs = jobs.filter((j) => j.city.roundTrip && j.out);
  pairs.forEach((j) => { j.pick = pickFlightOut(j.out.flights, j.date); });
  const picked = pairs.filter((j) => j.pick);
  search(picked.map((j) => ({
    origin: j.city.id, destination: ORLANDO, departure_date: j.date, return_date: j.date, selected_outbound: j.pick.selection,
  })), key).forEach((answer, i) => { picked[i].back = answer; });

  const trips = [], none = [], failed = [];
  for (const j of jobs) {
    if (!j.out || (!j.back && !(j.city.roundTrip && !j.pick))) { failed.push(j); continue; }
    const best = j.pick ? cheapestPair([j.pick], j.back.flights, j.date, (_out, back) => back.price.amount)
      : j.back ? cheapestPair(j.out.flights, j.back.flights, j.date, (out, back) => out.price.amount + back.price.amount)
      : null;
    if (best) trips.push({ ...j, ...best, links: j.city.roundTrip ? [j.back.search_url] : [j.out.search_url, j.back.search_url] });
    else none.push(j);
  }
  if (failed.length === jobs.length) throw new Error("Google Flights didn't answer. The next check will try again.");
  trips.sort((a, b) => a.price - b.price || b.minutes - a.minutes);
  return { trips, none, failed };
}

const leaves = (f) => f.segments[0].departure_local;
const lands = (f) => f.segments[f.segments.length - 1].arrival_local;
const usable = (f, date) =>
  f.price && f.price.amount > 0 && f.cabin_matches_request !== false && leaves(f).startsWith(date) && lands(f).startsWith(date);
/** Both times are on Orlando's clock, so they can be subtracted directly. */
const minutesBetween = (a, b) => (Date.parse(b + "Z") - Date.parse(a + "Z")) / 60000;

function pickFlightOut(flights, date) {
  const cutoff = `${date}T${LAST_CONNECTION_HOME}:00`;
  return flights
    .filter((f) => usable(f, date) && minutesBetween(lands(f), cutoff) >= SETTINGS.HOURS_IN_ORLANDO * 60)
    .sort((a, b) => a.price.amount - b.price.amount || (lands(a) < lands(b) ? -1 : 1))[0];
}

function cheapestPair(outs, backs, date, priceOf) {
  let best = null;
  for (const out of outs.filter((f) => usable(f, date)))
    for (const back of backs.filter((f) => usable(f, date))) {
      // Come home to the airport the car is parked at.
      if (back.destination !== out.origin) continue;
      const minutes = minutesBetween(lands(out), leaves(back));
      if (minutes < SETTINGS.HOURS_IN_ORLANDO * 60) continue;
      const price = priceOf(out, back);
      if (!best || price < best.price || (price === best.price && minutes > best.minutes)) best = { out, back, minutes, price };
    }
  return best;
}

/** Answers in the same order as asked; null where a search kept failing. */
function search(wanted, key) {
  const answers = wanted.map(() => null);
  let lastProblem = "";
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const left = answers.flatMap((a, i) => (a ? [] : [i]));
    if (left.length && attempt) Utilities.sleep(5000);
    for (let i = 0; i < left.length; i += SEARCHES_PER_REQUEST) {
      const batch = left.slice(i, i + SEARCHES_PER_REQUEST);
      const { results, problem } = askFirecrawl(batch.map((n) => wanted[n]), key);
      if (problem) lastProblem = problem;
      batch.forEach((n, k) => {
        const data = results[k] && results[k].data;
        if (data && Array.isArray(data.flights)) answers[n] = data;
      });
    }
  }
  if (lastProblem) console.log(lastProblem);
  return answers;
}

function askFirecrawl(searches, key) {
  let code, text;
  try {
    const res = UrlFetchApp.fetch("https://api.firecrawl.dev/v2/scrape", {
      method: "post", contentType: "application/json", muteHttpExceptions: true,
      headers: { Authorization: "Bearer " + key },
      payload: JSON.stringify({
        alexandria: searches.map((s) => ({
          provider: "flights-google-com", capability: "flights/search_flights",
          options: { ...s, adults: SETTINGS.TRAVELERS, limit: 50 },
        })),
      }),
    });
    code = res.getResponseCode();
    text = res.getContentText();
  } catch (e) {
    return { results: [], problem: "Couldn't reach Firecrawl: " + e.message };
  }
  // These won't fix themselves, so stop and say what to do.
  if (code === 401) throw new Error("Firecrawl didn't accept the key. Check FIRECRAWL_KEY in Script Properties.");
  if (code === 402) throw new Error("The Firecrawl account is out of credits. Add credits or check fewer dates.");
  if (code === 403) throw new Error("Firecrawl refused the search: " + text.slice(0, 300));
  try {
    const results = JSON.parse(text).data.alexandria;
    return { results: Array.isArray(results) ? results : [results] };
  } catch (e) {
    return { results: [], problem: `Firecrawl answered ${code}: ${text.slice(0, 300)}` };
  }
}

// ---- Writing the email ----

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (n) => "$" + Math.round(n);
function niceDate(date) {
  const d = new Date(date + "T00:00:00Z");
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()]}, ` +
    `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]} ${d.getUTCDate()}`;
}
function clock(local) {
  const h = Number(local.slice(11, 13));
  return `${h % 12 || 12}:${local.slice(14, 16)} ${h < 12 ? "AM" : "PM"}`;
}
const duration = (min) => `${Math.floor(min / 60)} hr${min % 60 ? ` ${min % 60} min` : ""}`;
const stops = (f) => (f.stops === 0 ? "nonstop" : f.stops === 1 ? "1 stop" : `${f.stops} stops`);
const airlines = (f) => [...new Set(f.segments.map((s) => s.airline_name))].join(" and ");
const legText = (f) => `${f.origin} ${clock(leaves(f))} to ${f.destination} ${clock(lands(f))}, ${airlines(f)}, ${stops(f)}`;
const list = (jobs) => jobs.map((j) => `${j.city.name} (${niceDate(j.date)})`).join(", ");

function describe(t) {
  const bag = t.out.bags_included && t.back.bags_included && t.out.bags_included.carry_on && t.back.bags_included.carry_on;
  return {
    title: `${t.city.name}, ${niceDate(t.date)}`,
    out: "Go: " + legText(t.out),
    back: "Back: " + legText(t.back),
    notes: `${duration(t.minutes)} in Orlando. ${bag ? "Carry-on included." : "Carry-on may cost extra."} ` +
      (t.links.length === 2 ? "Booked as two one-way tickets." : "Booked as one round trip."),
    links: t.links.map((url, i) => ({
      url: /^https:\/\/www\.google\.com\//.test(url) ? url : "https://www.google.com/travel/flights",
      label: t.links.length === 2 ? ["See the flight there", "See the flight back"][i] : "See these flights",
    })),
  };
}

function writeEmail({ trips, none, failed }) {
  const footnotes = [
    failed.length ? `Couldn't check: ${list(failed)}.` : "",
    none.length ? `No day trip found: ${list(none)}.` : "",
    `Prices are the total there and back for ${SETTINGS.TRAVELERS === 1 ? "one adult" : SETTINGS.TRAVELERS + " adults"}, ` +
      `from Google Flights, checked ${Utilities.formatDate(new Date(), TIME_ZONE, "EEE h:mm a")} Central. They can change before you book.`,
  ].filter(Boolean);
  if (!trips.length) return simpleEmail("No Orlando day trips found this time", footnotes);

  const top = trips[0];
  const row = (t, first) => {
    const d = describe(t);
    const links = d.links.map((l) => `<a href="${esc(l.url)}" style="color:#0b57d0;margin-right:16px">${l.label}</a>`).join(" ");
    return `<div style="padding:${first ? 20 : 16}px;margin:0 0 12px;border:${first ? "2px solid #14723b" : "1px solid #d5d9dd"};border-radius:10px">` +
      (first ? `<div style="color:#14723b;font-weight:bold;margin-bottom:4px">Cheapest right now</div>` : "") +
      `<div style="font-size:${first ? 36 : 22}px;font-weight:bold;line-height:1.2">${money(t.price)}</div>` +
      `<div style="font-size:${first ? 18 : 16}px;font-weight:bold;margin:2px 0 8px">${esc(d.title)}</div>` +
      `<div>${esc(d.out)}</div><div>${esc(d.back)}</div>` +
      `<div style="color:#555;margin:6px 0 10px">${esc(d.notes)}</div>${links}</div>`;
  };
  return {
    subject: `${money(top.price)} ${top.city.name} to Orlando and back, ${niceDate(top.date)}`,
    htmlBody: wrap(trips.map((t, i) => row(t, i === 0)).join("") +
      footnotes.map((n) => `<p style="color:#555;font-size:13px;margin:8px 0">${esc(n)}</p>`).join("")),
    body: trips.map((t) => {
      const d = describe(t);
      return [`${money(t.price)} ${d.title}`, d.out, d.back, d.notes, ...d.links.map((l) => `${l.label}: ${l.url}`)].join("\n");
    }).concat(footnotes).join("\n\n"),
  };
}

const wrap = (html) => `<div style="max-width:560px;font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f1f1f">${html}</div>`;
const simpleEmail = (subject, lines) => ({ subject, body: lines.join("\n\n"), htmlBody: wrap(lines.map((l) => `<p>${esc(l)}</p>`).join("")) });
const problemEmail = (message) => simpleEmail("Flight check didn't work this time", [message]);

import { reminderText } from "../src/core/league.ts";
import type { BoxScore } from "../src/core/box.ts";
import type { YearbookInfo } from "../src/core/yearbook.ts";
import type { HistoryInfo } from "../src/core/history.ts";
import type { LeagueInfo } from "../src/core/info.ts";
import type { PowerRow, StoryInfo } from "../src/core/power.ts";
import type { PlayersInfo } from "../src/core/players.ts";
import type { RecruitingInfo } from "../src/core/recruiting.ts";
import { mountNews } from "./news.ts";
import { mountPhone, type PhoneBackend } from "./phone.ts";
import type { Action, Row, Status, View } from "../src/core/types.ts";

/** Actions for the made-up league only. */
export type DemoAction = { type: "simulate"; what: "update" | "outage" };

export interface Backend {
  load(): Promise<View>;
  /** Everything on the League tab. */
  info(): Promise<LeagueInfo>;
  /** Everything on the Recruiting tab. */
  recruiting(): Promise<RecruitingInfo>;
  /** Champions and award winners, shown on the League tab. */
  history(): Promise<HistoryInfo>;
  yearbook(season: number): Promise<YearbookInfo>;
  /** One game's box score. */
  box(id: string): Promise<BoxScore>;
  /** Everything on the Stats tab. */
  players(): Promise<PlayersInfo>;
  act(action: Action | DemoAction): Promise<View>;
  /** Sends a message to every phone and Discord, and says how it went. */
  announce?(text: string): Promise<string>;
  /** Notifications on this phone; absent for a made-up league. */
  phone?: PhoneBackend;
  /** Extra buttons to show for a made-up league. */
  demoButtons?: { label: string; run: () => Promise<View> }[];
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Text always goes in as text, never as HTML: names come from other people. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", props: Partial<HTMLButtonElement & HTMLTextAreaElement> = {}) {
  const node: HTMLElementTagNameMap[K] = document.createElement(tag);
  Object.assign(node, props);
  if (text) node.textContent = text;
  return node;
}

const GROUPS: { title: string; css: string; statuses: Status[] }[] = [
  { title: "Haven't played", css: "not_played", statuses: ["not_played"] },
  { title: "Need to ready up", css: "played", statuses: ["played", "bye"] },
  { title: "Ready", css: "ready", statuses: ["ready"] },
  { title: "On autopilot", css: "autopilot", statuses: ["autopilot"] },
];

const formatDeadline = (ms: number) =>
  new Date(ms).toLocaleString([], {
    weekday: "short", hour: "numeric", minute: "2-digit",
    // A weekday alone is ambiguous once it is a week or more away.
    ...(Math.abs(ms - Date.now()) > 6 * 86_400_000 && { month: "short", day: "numeric" }),
  });

function ago(ms: number) {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} ${h === 1 ? "hour" : "hours"} ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Everyone's line is quiet except the one being followed, so colour never has to tell people apart. */
function drawStory(story: StoryInfo, meId?: string): HTMLElement {
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag: string, attrs: Record<string, string | number>, text = "") => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    node.textContent = text;
    return node;
  };
  const { weeks, lines, moments } = story;
  const row = 30, left = 26, right = 244, foot = 14 + lines.length * row;
  const x = (i: number) => left + (i * (right - left)) / (weeks.length - 1);
  const y = (n: number) => 14 + (n - 1) * row;
  const box = el("div", "", { className: "story" });
  const svg = make("svg", { viewBox: `0 0 360 ${foot + 8}`, role: "img", "aria-label": "Power ranking places by week" });
  const said = el("p");
  said.setAttribute("aria-live", "polite");
  lines.forEach((_, i) => svg.append(make("text", { x: 0, y: y(i + 1) + 5, class: "axis" }, String(i + 1))));
  svg.append(make("text", { x: left, y: foot + 4, class: "axis" }, weeks[0]), make("text", { x: right, y: foot + 4, class: "axis", "text-anchor": "end" }, weeks.at(-1)!));

  const pick = (id: string) => {
    for (const g of svg.querySelectorAll("g")) g.classList.toggle("on", g.dataset.id === id);
    // Drawn last, so it sits on top of the others.
    svg.append(svg.querySelector("g.on")!);
    const l = lines.find((p) => p.id === id)!;
    said.textContent = `${l.name}: ${l.places.map((p, i) => `${weeks[i]} ${p ? `#${p}` : "not ranked"}`).join(", ")}`;
  };
  for (const l of lines) {
    const g = make("g", { "data-id": l.id, role: "button", tabindex: 0, "aria-label": `Follow ${l.name}` });
    const at = l.places.flatMap((p, i) => (p ? [`${x(i)},${y(p)}`] : []));
    const [endX, endY] = at.at(-1)!.split(",");
    g.append(
      make("polyline", { points: at.join(" "), class: "hit" }), make("polyline", { points: at.join(" "), class: "path" }),
      make("circle", { cx: endX, cy: endY, r: 5 }),
      make("rect", { x: right + 6, y: Number(endY) - row / 2, width: 110, height: row, class: "hit" }),
      make("text", { x: right + 12, y: Number(endY) + 6 }, l.name.length > 16 ? `${l.name.slice(0, 15)}…` : l.name));
    g.addEventListener("click", () => pick(l.id));
    g.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") pick(l.id); });
    svg.append(g);
  }
  pick(lines.some((l) => l.id === meId) ? meId! : lines[0].id);
  const ul = el("ul");
  ul.append(...moments.map((t) => el("li", t, { className: "plain" })));
  box.append(svg, said, ul);
  return box;
}

export function mountApp(backend: Backend) {
  let view: View | null = null;
  let busy = false;
  let drawn = "";
  let phone: ReturnType<typeof mountPhone> | undefined;

  const meKey = () => `me:${view?.leagueName}`;
  // Kept in memory too, since some browsers block saved data.
  let meMemory: string | null = null;
  function me(): Row | undefined {
    let id = meMemory;
    try { id ??= localStorage.getItem(meKey()); } catch { /* blocked */ }
    return view?.rows.find((r) => r.id === id);
  }
  function setMe(id: string) {
    meMemory = id;
    try { localStorage.setItem(meKey(), id); } catch { /* blocked */ }
  }

  function notice(text: string, warn = false) {
    const n = $("notice");
    n.textContent = text;
    n.classList.toggle("warn", warn);
    n.hidden = !text;
  }

  async function run(work: () => Promise<View>) {
    if (busy) return;
    busy = true;
    try {
      view = await work();
      notice("");
    } catch (e) {
      // Show the latest list alongside the reason, so they can see what changed.
      try { view = await backend.load(); } catch { /* keep the old list */ }
      notice(e instanceof Error ? e.message : "That didn't work. Try again.", true);
      window.scrollTo({ top: 0 });
    } finally {
      busy = false;
      draw();
    }
  }
  const send = (action: Action) => run(() => backend.act(action));

  // -- Dialogs ---------------------------------------------------------------
  const dialog = $<HTMLDialogElement>("dialog");
  function openDialog(title: string, body: HTMLElement[], close = "Cancel") {
    $("dialog-title").textContent = title;
    $("dialog-body").replaceChildren(...body);
    $("dialog-close").textContent = close;
    if (!dialog.open) dialog.showModal();
  }
  $("dialog-close").onclick = () => dialog.close();

  function askWho(then?: () => void) {
    openDialog("Who are you?", view!.rows.map((r) =>
      el("button", `${r.name}, ${r.team}`, {
        type: "button", className: "plain",
        onclick: () => { setMe(r.id); dialog.close(); draw(); then?.(); },
      })));
  }

  // -- Drawing ---------------------------------------------------------------
  function drawRow(r: Row) {
    const li = el("li");
    const matchup = view!.noGames ? r.team : r.opponent ? `${r.team} ${r.opponent}` : r.status === "bye" ? `${r.team}, bye week` : r.team;
    const detail = r.markedBy ? `. Marked played by ${r.markedBy}` : r.status === "ready" && r.opponent && !r.result ? ". No score yet" : "";
    li.append(el("strong", r.name), el("small", matchup + detail));
    if (r.status === "not_played" || r.markedBy) {
      const undo = !!r.markedBy;
      const b = el("button", undo ? "Undo" : "Mark played", { type: "button", className: "plain", id: `row-${r.id}` });
      b.setAttribute("aria-label", undo ? `Undo ${r.name} marked as played` : `Mark ${r.name} as played`);
      b.onclick = () => (undo ? unmark(r.id) : mark(r.id));
      li.append(b);
    } else if (r.result) li.append(resultCell(r.result, r.box, r.name));
    return li;
  }

  function mark(memberId: string) {
    const by = me();
    if (!by) return askWho(() => mark(memberId));
    void send({ type: "mark", weekKey: view!.weekKey, memberId, byId: by.id });
  }
  const unmark = (memberId: string) => void send({ type: "unmark", weekKey: view!.weekKey, memberId });

  function draw() {
    if (!view) return;
    drawTimes(view);
    const who = me();
    // Redrawing only on change keeps focus and screen readers undisturbed.
    const key = JSON.stringify([view, who?.id]);
    if (key === drawn) return;
    drawn = key;
    if (backend.phone) (phone ??= mountPhone($("phone"), backend.phone, me, askWho)).follow(who);
    const v = view;

    $("league").textContent = v.leagueName;
    $("week").textContent = v.weekLabel;
    $("me").hidden = false;
    $("me").textContent = who ? `You're ${who.name}` : "Pick your name";

    const counted = v.rows.filter((r) => r.status !== "autopilot");
    const ready = counted.filter((r) => r.status === "ready").length;
    const toPlay = counted.filter((r) => r.status === "not_played").length;
    const laces = counted.map((_, i) => el("i", "", { className: i < ready ? "done" : "" }));
    $("laces").replaceChildren(...laces);
    $("laces").setAttribute("aria-label", `${ready} of ${counted.length} ready`);
    $("summary").textContent =
      ready === counted.length ? "Everyone is ready to advance"
      : toPlay ? `${toPlay} still to play, ${ready} of ${counted.length} ready`
      : v.noGames ? `${ready} of ${counted.length} ready`
      : `All games played, ${ready} of ${counted.length} ready`;

    const byhand = $("byhand");
    byhand.hidden = !v.startedByHand;
    byhand.firstElementChild!.textContent = `${v.weekLabel} was started by the commissioner. Scores will show once the game sends an update.`;

    const focused = document.activeElement?.id;
    $("groups").replaceChildren(...GROUPS.flatMap((g) => {
      const rows = v.rows.filter((r) => g.statuses.includes(r.status));
      if (!rows.length) return [];
      const box = el("div", "", { className: `group ${g.css}` });
      const h = el("h2", g.title);
      h.append(el("span", String(rows.length)));
      const ul = el("ul");
      ul.append(...rows.map(drawRow));
      box.append(h, ul);
      return [box];
    }));
    if (focused?.startsWith("row-")) $(focused)?.focus();

    const played = $<HTMLButtonElement>("played");
    played.textContent = who?.markedBy ? "Undo: I haven't played" : who && who.status !== "not_played" ? (v.noGames ? "No games right now" : who.status === "bye" ? "You have a bye" : "You're all set") : "I played my game";
    played.disabled = !!who && who.status !== "not_played" && !who.markedBy;

    $("chat").textContent = v.chat ?? "";
    $("chat").hidden = !v.chat;
    $("signed-up").hidden = !v.phones;
    if (v.phones) {
      const ul = el("ul");
      for (const p of v.phones) {
        const li = el("li");
        li.append(el("strong", p.name));
        if (p.noWarning) li.append(el("small", "Turned off the advance warning"));
        li.append(el("span", p.count > 1 ? `${p.count} phones` : p.count ? "On" : "Off", { className: "result" }));
        ul.append(li);
      }
      $("signed-up").replaceChildren(el("h3", "Who's signed up"), el("p", `${v.phones.filter((p) => p.count).length} of ${v.phones.length} have notifications on.`), ul);
    }
    const notes = v.rows.filter((r) => r.sourceNote);
    $("source").hidden = !notes.length;
    $("source-list").replaceChildren(...notes.map((r) => el("p", `${r.name}: ${r.sourceNote}`)));
    $("commish").hidden = v.role !== "commissioner";
    $("advance").hidden = v.startedByHand;
    $("advance").textContent = `We advanced to ${v.nextWeekLabel ?? "the next week"}`;
    $("undo-advance").hidden = !v.startedByHand;
    const input = $<HTMLInputElement>("deadline-input");
    if (document.activeElement !== input) input.value = v.deadline ? toLocalInput(v.deadline) : "";
    $("deadline-clear").hidden = !v.deadline;
    drawSchedule(v);
  }

  function drawTimes(v: View) {
    const d = $("deadline");
    d.textContent = v.deadline === null ? "No advance time set" : `${v.deadline < Date.now() ? "Advance was due" : "Advance"} ${formatDeadline(v.deadline)}`;
    const u = $("updated");
    u.textContent =
      v.freshness === "failed" ? `The last update from the game failed. This is from ${ago(v.syncedAt)}, plus anything marked by hand.`
      : v.freshness === "stale" ? `No update from the game since ${ago(v.syncedAt)}. Some of this may be out of date.`
      : `Updated from the game ${ago(v.syncedAt)}`;
    u.className = v.freshness === "ok" ? "" : "notice warn";
    // Normally a quiet line in the header; a warning sits on top of the list it casts doubt on.
    if (v.freshness === "ok") { if (d.nextElementSibling !== u) d.after(u); }
    else if ($("groups").previousElementSibling !== u) $("groups").before(u);
  }

  const toLocalInput = (ms: number) => {
    const d = new Date(ms);
    return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  };

  // -- Other tabs -----------------------------------------------------------
  // Each extra tab loads when opened, and redraws only when something changed.
  const tabs = {
    league: loader($("league-page"), () => backend.info(), drawInfo),
    recruiting: loader($("recruiting-page"), () => backend.recruiting(), drawRecruiting),
    players: loader($("players-page"), () => backend.players(), drawPlayers),
  };
  let tab: "week" | keyof typeof tabs = "week";
  function showTab(next: typeof tab) {
    tab = next;
    for (const t of ["week", "league", "recruiting", "players"] as const) {
      $(`tab-${t}`).setAttribute("aria-pressed", String(t === tab));
      $(`${t}-page`).hidden = t !== tab;
    }
    $("history-page").hidden = tab !== "league";
    $("yearbook-page").hidden = true;
    $("bar").hidden = tab !== "week";
    loadTab();
  }
  // Below the League tab, but loaded apart so trouble with one can't hide the other.
  const loadHistory = loader($("history-page"), () => backend.history(), drawHistory);
  function openYearbook(season: number) {
    const page = $("yearbook-page");
    $("league-page").hidden = $("history-page").hidden = true;
    page.hidden = false;
    const body = el("div", "", { className: "page" });
    const back = el("button", "Back to League", { type: "button", className: "plain", onclick: () => { showTab("league"); $("tabs").scrollIntoView(); } });
    const print = el("button", "Print or save", { type: "button", onclick: () => {
      // Closed parts would be left off the paper.
      const shut = [...page.querySelectorAll<HTMLDetailsElement>("details:not([open])")];
      for (const d of shut) d.open = true;
      window.addEventListener("afterprint", () => { for (const d of shut) d.open = false; }, { once: true });
      window.print();
    } });
    const line = el("div", "", { className: "line noprint" });
    line.append(back, print);
    page.replaceChildren(line, body);
    void loader(body, () => backend.yearbook(season), drawYearbook)();
    $("tabs").scrollIntoView();
  }
  const loadTab = () => {
    if (tab !== "week") void tabs[tab]();
    if (tab === "league") void loadHistory();
  };
  for (const t of ["week", "league", "recruiting", "players"] as const) $(`tab-${t}`).onclick = () => showTab(t);

  function loader<T>(page: HTMLElement, load: () => Promise<T>, drawIt: (data: T) => HTMLElement[]) {
    let last = "";
    return async () => {
      if (!last) page.replaceChildren(el("p", "Loading"));
      try {
        const data = await load();
        const key = JSON.stringify(data);
        if (key === last) return;
        last = key;
        page.replaceChildren(...drawIt(data));
      } catch (e) {
        // Keep whatever is already on screen; the next refresh tries again.
        if (!last) page.replaceChildren(el("p", e instanceof Error ? e.message : "Can't load this right now. Try again soon."));
      }
    };
  }

  /** The word joiner keeps a score such as 34-31 on one line. */
  const nowrap = (text: string) => text.replace(/(\d-)(?=\d)/g, "$1\u2060");
  function lineList(lines: { title?: string; text: string; user?: boolean }[]): HTMLElement {
    const ul = el("ul");
    for (const l of lines) {
      const li = el("li", "", { className: `plain${l.title ? " race" : ""}${l.user ? " users" : ""}` });
      if (l.title) li.append(el("small", l.title));
      li.append(nowrap(l.text));
      ul.append(li);
    }
    return ul;
  }
  /** "Biggest win: ..." reads better with its title on its own line. */
  const recapList = (lines: string[]) => lineList(lines.map((line) => {
    const [, title, rest] = line.match(/^([A-Z][a-z]+ [a-z]+): (.*)$/) ?? [];
    return title ? { title, text: rest } : { text: line };
  }));

  function drawYearbook(y: YearbookInfo): HTMLElement[] {
    const out: HTMLElement[] = [];
    const part = (title: string, ...rest: HTMLElement[]) => out.push(el("h2", title), ...rest);
    const cover = el("div", "", { className: "cover" });
    cover.append(el("p", $("league").textContent ?? ""), el("strong", String(y.season)), el("p", y.status));
    if (y.honors?.champion) cover.append(el("small", "National champion"), el("b", y.honors.champion));
    out.push(cover);
    if (!y.over) out.push(el("p", "This fills in as the season goes. Champions and awards come at the end."));

    if (!y.honors) part("Champions and awards", el("p", "These couldn't be loaded. Try again later."));
    else {
      const { national, conference, awards } = y.honors;
      if (national.length) part("National championship", lineList(national));
      if (conference.length) part("Conference champions", lineList(conference));
      if (awards.length) part("Awards", lineList(awards));
    }
    if (y.power) part(y.over ? "Final power rankings" : "Power rankings", drawPower(y.power.rows, false));
    if (y.story) part("Season story", drawStory(y.story, me()?.id));
    part("Season bests", lineList(y.records));

    part("Everyone's season", ...y.users.map((u) => {
      const d = el("details"), summary = el("summary"), lead = el("span", u.name, { className: "lead" });
      lead.append(el("small", u.team), ...u.about.map((t) => el("small", nowrap(t))));
      summary.append(lead, el("span", nowrap(u.record), { className: "series" }));
      d.append(summary, lineList(u.games.map((g) => ({ title: g.label, text: g.text }))));
      return d;
    }));
    if (y.meetings.length) part("User vs. user", lineList(y.meetings.map((text) => ({ text }))));
    if (y.leaders.length) part("Stat leaders", lineList(y.leaders.map((l) => ({ title: l.board, text: l.text }))));
    if (y.winners.length) part("Players of the week", lineList(y.winners.map((text) => ({ text }))));
    if (y.weeks.length)
      part("Week by week", ...y.weeks.map((w) => {
        const d = el("details");
        d.append(el("summary", w.label || "Week"), recapList(w.lines));
        return d;
      }));
    return out;
  }

  function drawPower(rows: PowerRow[], trends: boolean): HTMLElement {
    const ul = el("ul");
    rows.forEach((r, i) => {
      const li = el("li"), who = el("span", `${i + 1}. ${r.name}`, { className: "lead race" });
      const trend = !trends || r.moved === null ? "" : r.moved > 0 ? `Up ${r.moved}` : r.moved < 0 ? `Down ${-r.moved}` : "Same spot";
      who.append(el("small", [r.team, trend].filter(Boolean).join(". ")), el("small", nowrap(r.why)));
      li.append(who, el("span", String(r.score), { className: "series" }));
      ul.append(li);
    });
    return ul;
  }

  function drawHistory(info: HistoryInfo): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (info.trophies.length) {
      out.push(el("h2", "Trophy case"), el("p", "Titles, and awards won by their players and coaches."));
      const table = el("table"), head = el("tr");
      head.append(el("th", "User"), ...["National", "Conf.", "Awards"].map((t) => el("th", t, { className: "num" })));
      table.append(head);
      for (const t of info.trophies) {
        const tr = el("tr"), who = el("td");
        who.append(el("strong", t.name));
        tr.append(who, ...[t.national, t.conference, t.awards].map((n) => el("td", String(n), { className: "num" })));
        table.append(tr);
      }
      out.push(table);
    }
    out.push(el("h2", "League history"));
    if (info.seasons.length) out.push(el("p", "Tap a season to see its champions and award winners."));
    else out.push(el("p", "Champions and award winners will show once a season is finished."));
    for (const s of info.seasons) {
      const d = el("details"), summary = el("summary"), lead = el("span", String(s.season), { className: "lead" });
      lead.append(el("small", s.champion ? `Champion: ${s.champion}` : "No champion yet"));
      summary.append(lead);
      d.append(summary);
      for (const [title, lines] of [["National championship", s.national], ["Conference champions", s.conference], ["Awards", s.awards]] as const) {
        if (!lines.length) continue;
        const ul = el("ul");
        // The word joiner keeps a score such as 34-31 on one line.
        for (const l of lines) ul.append(el("li", l.text.replace(/(\d-)(?=\d)/g, "$1\u2060"), { className: l.user ? "plain users" : "plain" }));
        d.append(el("h3", title), ul);
      }
      out.push(d);
    }
    if (info.note) out.push(el("p", `Only you can see this. ${info.note}`));
    return out;
  }

  function drawRecruiting(info: RecruitingInfo): HTMLElement[] {
    const out: HTMLElement[] = [el("h2", "Class rankings")];
    if (info.classes.length) {
      out.push(el("p", "National rank. Tap a name to see their commits."));
      const table = el("table"), head = el("tr");
      head.append(el("th", "User"), ...["Rank", "5★", "4★", "3★", "All"].map((t) => el("th", t, { className: "num" })));
      table.append(head);
      for (const c of info.classes) {
        const tr = el("tr"), who = el("td");
        who.append(el("button", c.name, { type: "button", className: "name", onclick: () => showCommits(c) }), el("small", c.team));
        tr.append(who, ...[c.rank ? `#${c.rank}` : "", c.five, c.four, c.three, c.total].map((v) => el("td", String(v), { className: "num" })));
        table.append(tr);
      }
      out.push(table);
    } else out.push(el("p", info.waiting ? "Dynasty API hasn't collected recruiting for this league yet. It does that weekly, so check again after the next advance." : "Class rankings will show once recruiting starts."));

    out.push(el("h2", "Latest news"));
    if (info.news.length) {
      const ul = el("ul");
      for (const n of info.news) {
        const li = el("li", n.text, { className: n.bad ? "plain bad" : "plain" });
        li.append(el("span", n.when, { className: "when" }));
        ul.append(li);
      }
      out.push(ul);
    } else out.push(el("p", "No commits, flips or decommits for the league's schools yet."));
    return out;
  }

  function showCommits(c: RecruitingInfo["classes"][number]) {
    const table = el("table");
    for (const r of c.commits) {
      const tr = el("tr"), who = el("td", r.name);
      const facts = [r.position, r.transferFrom ? `transfer from ${r.transferFrom}` : r.rank ? `#${r.rank} nationally` : "", r.signed ? "signed" : "", r.devTrait ? `${r.devTrait} dev` : ""];
      who.append(el("small", facts.filter(Boolean).join(", ")));
      tr.append(who, el("td", `${r.stars}★`, { className: "num" }));
      table.append(tr);
    }
    openSheet(`${c.name}'s class`, c.commits.length ? table : el("p", c.total ? "The names aren't available yet." : "No commits yet."));
  }

  function drawPlayers(info: PlayersInfo): HTMLElement[] {
    const notYet = (what: string) => el("p", `Dynasty API hasn't collected ${what} for this league yet. It does that weekly, so check again after the next advance.`);
    const out: HTMLElement[] = [el("h2", "Heisman Watch")];
    if (!info.heisman) out.push(notYet("the Heisman Watch"));
    else if (!info.heisman.players.length) out.push(el("p", "Nobody is on the Heisman Watch yet."));
    else {
      out.push(el("p", `${info.heisman.asOf}. Your league's players are in yellow.`));
      const ul = el("ul");
      for (const p of info.heisman.players) {
        const li = el("li", `${p.rank}. ${p.name}`, { className: `plain race${p.user ? " users" : ""}` });
        li.append(...[[p.about, p.trend].filter(Boolean).join(". "), p.line, p.game].filter(Boolean).map((t) => el("small", t)));
        ul.append(li);
      }
      out.push(ul);
    }

    out.push(el("h2", "Players of the Week"));
    const w = info.weekly;
    if (!w) out.push(notYet("weekly awards"));
    else if (!w.top.length && !w.others.length) out.push(el("p", "No weekly awards yet this season."));
    else {
      const winners = (list: typeof w.top) => {
        const ul = el("ul");
        for (const p of list) {
          const li = el("li", p.name, { className: `plain race${p.user ? " users" : ""}` });
          li.append(...[p.title, p.about, p.line, p.game].filter(Boolean).map((t) => el("small", t)));
          ul.append(li);
        }
        return ul;
      };
      const more = (title: string, body: HTMLElement) => {
        const d = el("details");
        d.append(el("summary", title), body);
        return d;
      };
      out.push(el("p", `${w.asOf}. Your league's players are in yellow.`));
      // With nobody to feature, show everyone straight away.
      out.push(winners(w.top.length ? w.top : w.others));
      if (w.top.length && w.others.length) out.push(more(`Other conference winners (${w.others.length})`, winners(w.others)));
      if (w.earlier.length) {
        const ul = el("ul");
        ul.append(...w.earlier.map((t) => el("li", t, { className: "plain" })));
        out.push(more(`Your league's earlier winners (${w.earlier.length})`, ul));
      }
    }

    out.push(el("h2", "Season leaders"));
    const l = info.leaders;
    if (!l) out.push(notYet("player stats"));
    else {
      out.push(el("p", l.boards.length ? `${l.asOf}. Only players on your league's teams. Tap one to see the top ${Math.max(...l.boards.map((b) => b.players.length))}.` : "No player stats to show yet."));
      for (const b of l.boards) {
        const d = el("details"), s = el("summary"), lead = el("span", b.board, { className: "lead" });
        lead.append(el("small", `${b.players[0].name}, ${b.players[0].about}`));
        s.append(lead, el("span", b.players[0].value, { className: "series" }));
        const table = el("table");
        b.players.forEach((p, i) => {
          const tr = el("tr"), who = el("td", `${i + 1}. ${p.name}`);
          who.append(el("small", p.about));
          tr.append(who, el("td", p.value, { className: "num" }));
          table.append(tr);
        });
        d.append(s, table);
        out.push(d);
      }
      if (l.note) out.push(el("p", `Only you can see this. ${l.note}`));
    }
    return out;
  }

  /** A read-only dialog that opens scrolled to the top. */
  function openSheet(title: string, ...body: HTMLElement[]) {
    openDialog(title, body, "Close");
    $("dialog-close").focus({ preventScroll: true });
    dialog.scrollTop = 0;
  }

  function drawInfo(info: LeagueInfo): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (info.recap) {
      out.push(el("h2", `${info.recap.label} recap`), recapList(info.recap.lines));
    }
    if (info.next) {
      const ul = el("ul");
      for (const g of info.next.games) ul.append(el("li", `${g.away} at ${g.home}`, { className: g.users ? "plain users" : "plain" }));
      if (info.next.byes.length) ul.append(el("li", `Bye: ${info.next.byes.join(", ")}`, { className: "plain" }));
      out.push(el("h2", `Next up, ${info.next.label}`), ul);
    }

    out.push(el("h2", "Standings"));
    if (info.standings.length) {
      out.push(el("p", "Tap a name to see their season."));
      const table = el("table"), head = el("tr");
      head.append(el("th", "User"), el("th", "Record", { className: "num" }), el("th", "Conf.", { className: "num" }), el("th", "Top 25", { className: "num" }));
      table.append(head);
      for (const s of info.standings) {
        const tr = el("tr"), who = el("td");
        who.append(el("button", s.name, { type: "button", className: "name", onclick: () => showSeason(info, s.id, s.name) }), el("small", `${s.team}, ${s.conference}`));
        tr.append(who, el("td", s.record, { className: "num" }), el("td", s.confRecord, { className: "num" }), el("td", s.rank ? `#${s.rank}` : "", { className: "num" }));
        table.append(tr);
      }
      out.push(table);
    } else out.push(el("p", "Standings will show once the season has started."));

    out.push(el("h2", "Playoff picture"));
    const { playoff } = info;
    if (typeof playoff === "string")
      out.push(el("p", playoff === "early" ? "This starts once games have been played and the Top 25 is out." : "The field is set, so there's nothing left to project."));
    else {
      out.push(el("p", "The 12 teams that would get in if the season ended today."));
      const ul = el("ul");
      for (const u of playoff.users) {
        const li = el("li"), who = el("span", u.name, { className: "lead race" });
        who.append(el("small", u.team), el("small", u.about));
        li.append(who, el("span", u.status === "in" ? `In, #${u.seed}` : u.status === "bubble" ? "Bubble" : "Out", { className: "series" }));
        ul.append(li);
      }
      const field = el("details"), all = el("ul");
      for (const t of playoff.field) {
        const li = el("li", `${t.seed}. ${t.name}`, { className: `plain race${t.user ? " users" : ""}` });
        li.append(el("small", t.about));
        all.append(li);
      }
      field.append(el("summary", "See all 12 teams"), all, el("h3", "First round"), ...playoff.games.map((g) => el("p", g)));
      out.push(ul, field);
    }

    out.push(el("h2", "Power rankings"));
    if (info.power) {
      out.push(el("p", `${info.power.through ? `Through ${info.power.through}. ` : ""}Half is record, a quarter is winning margin and a quarter is who they've beaten.`));
      out.push(drawPower(info.power.rows, true));
    } else out.push(el("p", "These start once the first week is finished."));

    out.push(el("h2", "Season story"));
    if (info.story) out.push(el("p", "Everyone's place in the power rankings, week by week. Tap a name to follow them."), drawStory(info.story, me()?.id));
    else out.push(el("p", "This starts once two weeks are finished."));

    out.push(el("h2", "Who's holding us up"));
    const { waits } = info;
    if (waits?.rows.length) {
      out.push(el("p", `Weeks each user was the last to play, since ${waits.since}. Byes and autopilot don't count.`));
      if (waits.latest) out.push(el("p", `Last to play in ${waits.latest}.`));
      const ul = el("ul");
      for (const r of waits.rows) {
        const li = el("li");
        li.append(el("span", r.name, { className: "lead race" }), el("span", `${r.last} of ${r.of}`, { className: "series" }));
        ul.append(li);
      }
      out.push(ul);
    } else out.push(el("p", "The page has started keeping track. The first answer comes when this week is finished."));

    out.push(el("h2", "Head to head"));
    if (info.missing.length) out.push(el("p", `${info.missing.join(", ")} couldn't be loaded, so some games may be missing.`));
    if (info.rivalries.length) {
      out.push(el("p", `Games between users since ${info.since}. Tap one to see the scores.`));
      for (const r of info.rivalries) {
        const d = el("details"), s = el("summary");
        s.append(el("span", r.aWins === r.bWins ? `${r.a} and ${r.b} are even` : `${r.a} leads ${r.b}`), el("span", `${r.aWins}-${r.bWins}`, { className: "series" }));
        d.append(s, ...r.games.map((g) => el("p", g)));
        out.push(d);
      }
    } else out.push(el("p", "No games between users yet."));

    if (info.yearbooks.length) {
      const line = el("div", "", { className: "line" });
      line.append(...info.yearbooks.map((y) => el("button", y === info.season ? `${y} so far` : String(y), { type: "button", className: "plain", onclick: () => openYearbook(y) })));
      out.push(el("h2", "Yearbooks"), el("p", "Each season on one page, with champions, best games and everyone's year."), line);
    }
    return out;
  }

  function showSeason(info: LeagueInfo, id: string, name: string) {
    const games = info.schedules[id] ?? [];
    const table = el("table");
    for (const g of games) {
      const tr = el("tr"), what = el("td", g.opponent);
      if (g.label) what.append(el("small", g.label));
      const score = el("td", "", { className: "num" });
      if (g.result) score.append(resultCell(g.result, g.box, `${name} ${g.opponent}`, () => showSeason(info, id, name)));
      tr.append(what, score);
      table.append(tr);
    }
    openSheet(`${name}, ${info.season}`, games.length ? table : el("p", "No games on the schedule yet."));
  }

  // -- Box scores ------------------------------------------------------------
  /** A result, as a button when there is a box score behind it. */
  function resultCell(result: string, box: string | null, whose: string, back?: () => void): HTMLElement {
    if (!box) return el("span", result, { className: "result" });
    const b = el("button", result, { type: "button", className: "result box", onclick: () => void showBox(box, back) });
    b.setAttribute("aria-label", `${result}, box score for ${whose}`);
    return b;
  }

  let boxAsked = 0;
  async function showBox(id: string, back?: () => void) {
    const asked = ++boxAsked;
    const backButton = back ? [el("button", "Back to the season", { type: "button", className: "plain", onclick: () => { boxAsked++; back(); } })] : [];
    openSheet("Box score", el("p", "Loading"), ...backButton);
    let title = "Box score", body: HTMLElement[];
    try {
      const b = await backend.box(id);
      title = `${b.away.team} ${b.away.score}, ${b.home.team} ${b.home.score}`;
      body = drawBox(b);
    } catch (e) {
      body = [el("p", e instanceof Error ? e.message : "Can't load this box score. Try again soon.")];
    }
    // Closed, or something else opened, while this was loading.
    if (asked === boxAsked && dialog.open) openSheet(title, ...body, ...backButton);
  }
  dialog.addEventListener("close", () => boxAsked++);

  function drawBox(b: BoxScore): HTMLElement[] {
    const grid = (heads: string[], rows: (string | HTMLElement)[][]) => {
      const table = el("table"), head = el("tr");
      head.append(...heads.map((h, i) => el("th", h, { className: i ? "num" : "" })));
      table.append(head, ...rows.map((cells) => {
        const tr = el("tr");
        tr.append(...cells.map((c, i) => {
          const td = el("td", "", { className: i ? "num" : "" });
          td.append(c);
          return td;
        }));
        return tr;
      }));
      return table;
    };
    const named = (name: string, about: string) => {
      const span = el("span", name);
      if (about) span.append(el("small", about));
      return span;
    };
    const teams = [b.away, b.home];
    const quarters = b.home.quarters.map((_, i) => (i < 4 ? String(i + 1) : "OT"));
    const out: HTMLElement[] = [
      grid(["", ...quarters, "Final"], teams.map((t) => [
        named(t.rank ? `#${t.rank} ${t.team}` : t.team, t.user ?? ""), ...t.quarters.map(String), el("strong", String(t.score)),
      ])),
    ];
    if (b.teamStats.length) out.push(el("h3", "Team stats"), grid(["", b.away.team, b.home.team], b.teamStats.map((r) => [r.label, r.away, r.home])));
    for (const s of b.sections) {
      const d = el("details");
      d.append(el("summary", s.title), grid(["", ...s.columns], s.rows.map((r) => [named(r.name, r.about), ...r.values])));
      out.push(d);
    }
    return out;
  }

  // -- Controls --------------------------------------------------------------
  $("me").onclick = () => view && askWho();
  $("played").onclick = () => {
    if (!view) return;
    const go = () => {
      const w = me()!;
      if (w.markedBy) unmark(w.id);
      else if (w.status === "not_played") mark(w.id);
    };
    if (me()) go(); else askWho(go);
  };
  $("remind").onclick = async () => {
    if (!view) return;
    const text = reminderText(view, view.deadline && view.deadline > Date.now() ? formatDeadline(view.deadline) : null);
    try {
      await navigator.clipboard.writeText(text);
      const b = $("remind");
      b.textContent = "Reminder copied";
      setTimeout(() => (b.textContent = "Copy reminder"), 2000);
    } catch {
      const box = el("textarea", "", { value: text, readOnly: true });
      openDialog("Copy this reminder", [box], "Done");
      box.select();
    }
  };
  // -- Automatic advance times ----------------------------------------------
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const dayBoxes = DAYS.map((day, i) => {
    const label = el("label", "", { className: "day" }), input = Object.assign(document.createElement("input"), { type: "checkbox", checked: [1, 3, 5].includes(i) });
    input.setAttribute("aria-label", day);
    label.append(input, el("span", day.slice(0, 3)));
    $("auto-days").append(label);
    return input;
  });
  let shownSchedule: string | undefined;
  function drawSchedule(v: View) {
    const s = v.schedule;
    $("auto-note").hidden = !s;
    $("auto-note").textContent = v.overridden ? "Changed for this week only. The next week goes back to automatic." : "Set automatically. Save a different time to change only this week.";
    $("auto-back").hidden = !v.overridden;
    $("auto-off").hidden = !s;
    $("auto-save").textContent = s ? "Save changes" : "Turn on";
    const clock = (time: string) => new Date(`2000-01-01T${time}`).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    $("auto-status").textContent = s
      ? `On: ${new Intl.ListFormat("en").format(s.days.map((d) => DAYS[d]))} at ${clock(s.time)}.`
      : "Off. Turn this on to have the next advance set for you each week.";
    // Only when it changed, so a refresh can't undo what's being picked.
    const key = JSON.stringify(s);
    if (s && key !== shownSchedule) {
      dayBoxes.forEach((b, i) => (b.checked = s.days.includes(i)));
      $<HTMLInputElement>("auto-time").value = s.time;
    }
    shownSchedule = key;
  }
  $("auto-form").onsubmit = (e) => {
    e.preventDefault();
    const days = DAYS.flatMap((_, i) => (dayBoxes[i].checked ? [i] : []));
    const schedule = { days, time: $<HTMLInputElement>("auto-time").value, zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
    void send({ type: "setSchedule", weekKey: view!.weekKey, schedule });
  };
  $("auto-off").onclick = () => void send({ type: "setSchedule", weekKey: view!.weekKey, schedule: null });
  $("auto-back").onclick = () => void send({ type: "backToSchedule", weekKey: view!.weekKey });

  $("deadline-form").onsubmit = (e) => {
    e.preventDefault();
    const at = new Date($<HTMLInputElement>("deadline-input").value).getTime();
    $("deadline-input").blur();
    void send({ type: "setDeadline", weekKey: view!.weekKey, at });
  };
  $("deadline-clear").onclick = () => send({ type: "setDeadline", weekKey: view!.weekKey, at: null });
  $("advance").onclick = () => {
    const v = view!;
    openDialog(`Start ${v.nextWeekLabel ?? "the next week"}?`, [
      el("p", `Everyone goes back to “Haven't played” and ${view!.schedule ? "the next automatic advance time is set" : "the deadline clears"}. You can go back if this was a mistake.`),
      el("button", "Start the week", { type: "button", onclick: () => { dialog.close(); void send({ type: "advance", weekKey: v.weekKey }); } }),
    ]);
  };
  $("undo-advance").onclick = () => send({ type: "undoAdvance", weekKey: view!.weekKey });

  if (backend.demoButtons) {
    $("demo").hidden = false;
    $("demo-buttons").append(...backend.demoButtons.map((b) =>
      el("button", b.label, { type: "button", className: "plain", onclick: () => run(b.run) })));
  }

  // -- Keeping current -------------------------------------------------------
  async function refresh() {
    if (busy || document.hidden) return;
    try {
      const next = await backend.load();
      // An action that started meanwhile has the newer answer.
      if (!busy) { view = next; draw(); }
      loadTab();
    } catch (e) {
      if (view) drawTimes(view);
      notice(view ? "Can't reach the league page right now. Showing the last list." : e instanceof Error ? e.message : "Can't load the league. Try again soon.", true);
      return;
    }
    if ($("notice").textContent?.startsWith("Can't")) notice("");
  }
  if (backend.announce) {
    const box = $<HTMLTextAreaElement>("announce-text"), said = $("announce-said");
    const say = (text: string) => { said.textContent = text; said.hidden = !text; };
    $("announce").hidden = false;
    $<HTMLFormElement>("announce").onsubmit = (e) => {
      e.preventDefault();
      const text = box.value.trim();
      if (!text) return say("Type a message first.");
      say("");
      const go = el("button", "Send it", { type: "button" });
      go.onclick = async () => {
        go.disabled = true;
        dialog.close();
        say("Sending.");
        try {
          say(await backend.announce!(text));
          // Unless they've already started on the next one.
          if (box.value.trim() === text) box.value = "";
        } catch (err) { say(err instanceof Error ? err.message : "That didn't work. Try again."); }
      };
      openDialog("Send this to everyone?", [el("p", text, { className: "quote" }), el("p", "It can't be taken back from phones."), go]);
    };
  }
  if (backend.phone) mountNews($("news"), backend.phone.base, ago);
  setInterval(refresh, 60_000);
  document.addEventListener("visibilitychange", refresh);
  void refresh();
}

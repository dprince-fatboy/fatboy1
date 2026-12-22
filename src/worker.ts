import { DurableObject } from "cloudflare:workers";
import { DynastyClient } from "cfb27-dynasty";
import page from "../dist/app.html";
import icon180 from "../web/icons/icon-180.png";
import icon192 from "../web/icons/icon-192.png";
import icon512 from "../web/icons/icon-512.png";
import { demoBox, demoHistory, demoLeagueData, demoNotes, demoPlayers, demoRecap, demoRecruiting, demoSnapshot, demoWaits, nextDemoSnapshot } from "./core/demo.ts";
import type { BoxScore } from "./core/box.ts";
import { buildHistory, type HistoryInfo } from "./core/history.ts";
import { buildInfo, type LeagueData, type LeagueInfo } from "./core/info.ts";
import { buildPlayers, type PlayersData, type PlayersInfo } from "./core/players.ts";
import { buildYearbook, type SeasonNotes, type YearbookInfo } from "./core/yearbook.ts";
import { planRecap, recapLines, type RecapState, type TopPlayer } from "./core/recap.ts";
import { planPost, recapDue, type PostState } from "./core/posts.ts";
import { buildRecruiting, type RecruitingInfo } from "./core/recruiting.ts";
import { ActionError, act, buildView, ingest, newRecord } from "./core/league.ts";
import { ALERTS, planAlerts, type Alert, type AlertKind, type AlertState } from "./core/alerts.ts";
import { newPushKeys, senderToken, sendPush, validSubscription, type PushKeys, type Sent, type Subscription } from "./push.ts";
import { SERVICE_WORKER } from "./sw.ts";
import { noteWaits, type WaitLog } from "./core/waits.ts";
import type { Action, LeagueRecord, Role, View, Week } from "./core/types.ts";
import { fetchBox, fetchHistory, fetchLeague, fetchPlayers, fetchRecruiting, fetchTopPlayers, toLeagueData, toPlayers, toRecruiting, toSeason, toSnapshot } from "./dynasty-api.ts";

interface Env {
  LEAGUE: DurableObjectNamespace<League>;
  /** Secret part of the link everyone gets. */
  LEAGUE_CODE: string;
  /** Secret part of the commissioner's link. */
  COMMISH_CODE: string;
  /** Without it, the page shows the made-up league. */
  DYNASTY_API_KEY?: string;
  /** The tracking account's name in the game, so it can be hidden. */
  TRACKER_NAME?: string;
  /** How often the chosen plan syncs. Default: once a day, the free plan. */
  SYNC_MINUTES?: string;
  /** Where to post in Discord. Anyone who has it can post there, so it stays a secret. */
  DISCORD_WEBHOOK_URL?: string;
  /** Only for testing against a stand-in. */
  DYNASTY_API_URL?: string;
}

type Result = { view: View } | { error: string };

interface Saved {
  source: "demo" | "api";
  /** When Dynasty API was last asked, whether or not it answered. */
  askedAt: number;
  rec: LeagueRecord;
}

/** One phone with notifications on. */
interface Phone {
  sub: Subscription;
  memberId: string;
  wants: AlertKind[];
  /** Set once the person has been offered the recap. */
  recap?: true;
  /** Fingerprint of the link it signed up with, so changing a leaked code cuts it off. */
  link: string;
  /** The page's address without its secret part; push services ask who is sending. */
  origin: string;
}
type PhoneAnswer = { phone: { memberId: string; wants: AlertKind[] } | null } | { error: string };
/** Phones that had every notification on before recaps existed get those too. */
const wantsOf = (p: Phone): AlertKind[] => {
  const all = Object.keys(ALERTS) as AlertKind[];
  return !p.recap && all.every((k) => k === "recap" || p.wants.includes(k)) ? all : p.wants;
};
const MAX_PHONES = 200;
const MAX_ANNOUNCEMENT = 500;
const fingerprint = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

type Page<T> = { page: T } | { error: string };

interface Kept<T> {
  /** The game update this was read after. */
  syncedAt: number;
  data: T;
}

const NO_BOX = "Dynasty API doesn't have this box score yet. Try again after the next update.";
const NOT_CONNECTED = "The league isn't connected yet. Try again in a few minutes.";

/** Dynasty API only re-serves its last sync, so asking more often gains little. */
const ASK_EVERY_MS = 2 * 60_000;

/** Holds the one league. Storage calls run one request at a time, so taps can't overwrite each other. */
export class League extends DurableObject<Env> {
  private client?: DynastyClient;
  private asking?: Promise<string | null>;
  private posting = false;
  /** Why each tab last failed, for the commissioner. */
  private reasons = new Map<string, string>();
  /** Fetches under way, so people opening a tab together share one. */
  private fetching = new Map<string, Promise<unknown>>();

  private get source(): Saved["source"] {
    return this.env.DYNASTY_API_KEY ? "api" : "demo";
  }

  private async saved(): Promise<Saved | undefined> {
    const s = await this.ctx.storage.get<Saved>("league");
    if (s?.source === this.source) return s;
    if (this.source === "api") return undefined;
    const now = Date.now();
    const demo: Saved = { source: "demo", askedAt: now, rec: newRecord(demoSnapshot(now)) };
    await this.ctx.storage.put("league", demo);
    return demo;
  }

  private api(): DynastyClient {
    return (this.client ??= new DynastyClient({
      apiKey: this.env.DYNASTY_API_KEY!, baseUrl: this.env.DYNASTY_API_URL, timeoutMs: 8000, maxRetries: 0,
      fetch: (input, init) => fetch(input, init),
    }));
  }

  /** Asks Dynasty API for news. Returns what went wrong, if anything. */
  private async ask(): Promise<string | null> {
    let update: (rec?: LeagueRecord) => LeagueRecord | undefined;
    let problem: string | null = null;
    try {
      const snapshot = toSnapshot(await fetchLeague(this.api()), {
        trackerName: this.env.TRACKER_NAME ?? "",
        syncEveryMs: (Number(this.env.SYNC_MINUTES) || 1440) * 60_000,
      });
      update = (rec) => (rec ? ingest(rec, snapshot, Date.now()) : newRecord(snapshot));
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
      console.error("Dynasty API:", problem);
      update = (rec) => rec && { ...rec, snapshot: { ...rec.snapshot, syncFailed: true } };
    }
    // Read again only now: someone may have tapped while we were waiting.
    const rec = update((await this.saved())?.rec);
    if (rec) {
      await this.ctx.storage.put("league", { source: "api", askedAt: Date.now(), rec } satisfies Saved);
      const waits = noteWaits(await this.ctx.storage.get<WaitLog>("waits"), rec.snapshot);
      if (waits) await this.ctx.storage.put("waits", waits);
    }
    return problem;
  }

  /** The league, asking for news first if it has been a while. */
  private async fresh(): Promise<Saved | undefined> {
    const s = await this.saved();
    if (this.source !== "api" || (s && Date.now() - s.askedAt <= (this.env.DYNASTY_API_URL ? 500 : ASK_EVERY_MS))) return s;
    // Everyone who opens the page at once shares one request.
    this.asking ??= this.ask().finally(() => (this.asking = undefined));
    await this.asking;
    return this.saved();
  }

  async view(role: Role): Promise<Result> {
    const s = await this.fresh();
    if (!s) return { error: NOT_CONNECTED };
    return { view: await this.viewFor(s.rec, role) };
  }

  private async viewFor(rec: LeagueRecord, role: Role): Promise<View> {
    const view = buildView(rec, role, Date.now());
    return role === "commissioner" ? { ...view, chat: await this.chatStatus(), ...(this.source === "api" && { phones: await this.signedUp(rec) }) } : view;
  }

  /** Who has notifications on, those without first. */
  private async signedUp(rec: LeagueRecord): Promise<View["phones"]> {
    const phones = (await this.phones()).map(([, p]) => p);
    return rec.snapshot.members.filter((m) => !m.tracker).map((m) => {
      const mine = phones.filter((p) => p.memberId === m.id);
      return { name: m.name, count: mine.length, noWarning: !!mine.length && !mine.some((p) => wantsOf(p).includes("deadline")) };
    }).sort((x, y) => Math.min(x.count, 1) - Math.min(y.count, 1) || x.name.localeCompare(y.name));
  }


  private async chatStatus(): Promise<string> {
    if (this.source === "demo") return "Discord posts start once a real league is connected.";
    if (!this.env.DISCORD_WEBHOOK_URL) return "Discord posts are off.";
    if (!this.webhook()) return "Discord posts are off: DISCORD_WEBHOOK_URL isn't a Discord webhook link.";
    const problem = await this.ctx.storage.get<string>("chat-problem");
    if (problem) return `Discord posts aren't going through. Reason: ${problem}`;
    return (await this.ctx.storage.get("posts")) ? "Discord posts are on." : "Discord posts are on. The first one should arrive within 5 minutes.";
  }

  private webhook(): string | null {
    const url = this.env.DISCORD_WEBHOOK_URL?.trim() ?? "";
    const real = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+(?:\?thread_id=\d+)?$/;
    return real.test(url) || (this.env.DYNASTY_API_URL && url) ? url : null;
  }

  /** Runs every few minutes: checks the game and posts anything new. */
  async tick(): Promise<void> {
    const url = this.webhook();
    if (this.source !== "api" || this.posting) return;
    this.posting = true;
    try {
      // Asked even without Discord, so the page notices when each user finishes.
      const s = await this.fresh();
      if (!s) return;
      // Trouble here must not hold up Discord.
      await this.alert(s.rec).catch((e) => console.error("Notifications:", e));
      // The page and Discord usually want the same players, so they're only fetched once.
      let found: Promise<TopPlayer[]> | undefined;
      const best = (week: Week) => (found ??= fetchTopPlayers(this.api(), week.games.flatMap((g) => g.box ?? [])));
      await this.recap(s.rec, best).catch((e) => console.error("Recap:", e));
      if (!url) return;
      const state = await this.ctx.storage.get<PostState>("posts");
      const now = Date.now();
      const recap = recapDue(s.rec, state, now);
      const [top, league] = recap
        ? await Promise.all([best(recap), this.leagueData(s.rec)])
        : [[], undefined];
      const plan = planPost(s.rec, state, now, top, league && buildInfo(s.rec, league).power);
      if (plan.text) {
        const problem = await this.send(url, plan.text);
        if (problem) {
          // Nothing is remembered, so the next run tries the same post again.
          console.error("Discord:", problem);
          await this.ctx.storage.put("chat-problem", problem);
          return;
        }
        await this.ctx.storage.delete("chat-problem");
      }
      if (JSON.stringify(plan.state) !== JSON.stringify(state)) await this.ctx.storage.put("posts", plan.state);
    } finally {
      this.posting = false;
    }
  }

  /** Tells each phone what its person asked to hear about. */
  private async alert(rec: LeagueRecord): Promise<void> {
    const state = await this.ctx.storage.get<AlertState>("alerts");
    const plan = planAlerts(rec, state, Date.now());
    // Saved first: a missed notification is better than the same one every five minutes.
    if (JSON.stringify(plan.state) !== JSON.stringify(state)) await this.ctx.storage.put("alerts", plan.state);
    if (!plan.alerts.length) return;
    await Promise.all((await this.phones()).map(async ([key, phone]) => {
      for (const a of plan.alerts)
        if (a.memberId === phone.memberId && wantsOf(phone).includes(a.kind)) await this.push(key, phone, a);
    }));
  }

  /** Keeps last week's recap for the League tab, and tells phones when a new one is ready. */
  private async recap(rec: LeagueRecord, best: (week: Week) => Promise<TopPlayer[]>): Promise<void> {
    const before = await this.ctx.storage.get<RecapState>("recap");
    const { due, state } = planRecap(rec, before, Date.now());
    const pending = state.pending;
    let after = state;
    if (due && pending) {
      const lines = recapLines(rec, due.games, await best(due));
      after = { ...state, pending: null, shown: lines.length ? { label: pending.label, lines } : state.shown };
    }
    if (JSON.stringify(after) !== JSON.stringify(before)) await this.ctx.storage.put("recap", after);
    const { shown } = after;
    // Once a week, the yearbook saves what the game won't keep: stats, and the week's top players.
    if (!after.pending && !after.noted) {
      const { lastWeek } = rec.snapshot;
      const box = lastWeek?.games.find((g) => g.box)?.box;
      const top = shown && (!lastWeek?.label || lastWeek.label === shown.label) ? shown.lines.filter((l) => l.startsWith("Top ")) : [];
      if (box && top.length) await this.note(parseInt(box), { tops: [{ box, lines: top }] });
      if (await this.playersData(rec)) await this.ctx.storage.put("recap", { ...after, noted: true });
    }
    if (!due || !pending || pending.old || !shown || shown === state.shown) return;
    const news = { title: `${shown.label} recap`, body: shown.lines.join("\n").slice(0, 1500), kind: "recap" };
    await Promise.all((await this.phones()).map(([key, phone]) => (wantsOf(phone).includes("recap") ? this.push(key, phone, news) : null)));
  }

  /** Every phone with notifications on, dropping any that signed up with a link that has since changed. */
  private async phones(): Promise<[string, Phone][]> {
    const links = await Promise.all([this.env.LEAGUE_CODE, this.env.COMMISH_CODE].map((c) => fingerprint(c)));
    const all = [...(await this.ctx.storage.list<Phone>({ prefix: "phone:" }))];
    await Promise.all(all.filter(([, p]) => !links.includes(p.link)).map(([key]) => this.ctx.storage.delete(key)));
    return all.filter(([, p]) => links.includes(p.link));
  }

  /** The commissioner's own words, to every phone and Discord. */
  async announce(message: unknown, role: Role): Promise<{ said: string } | { error: string }> {
    if (role !== "commissioner") return { error: "Only the commissioner link can do that." };
    const text = typeof message === "string" ? message.trim() : "";
    if (!text || text.length > MAX_ANNOUNCEMENT) return { error: `Write a message of up to ${MAX_ANNOUNCEMENT} characters.` };
    const s = await this.saved();
    if (!s || s.source !== "api") return { error: "Announcements start once a real league is connected." };
    const url = this.webhook(), title = "From the commissioner", tag = `announce:${Date.now()}`;
    const [chat, sent] = await Promise.all([
      url ? this.send(url, `**${title}**\n${text}`) : null,
      this.phones().then((all) => Promise.all(all.map(([key, phone]) => this.push(key, phone, { title, body: text, kind: "announce", tag })))),
    ]);
    const live = sent.filter((x) => x !== "gone"), got = live.filter((x) => x === "ok").length;
    const phones = !live.length ? "No phones have notifications on"
      : got === live.length ? `Sent to ${got} ${got === 1 ? "phone" : "phones"}` : `Sent to ${got} of ${live.length} phones`;
    const where = !url ? "Discord posts are off" : chat ? `Discord didn't get it: ${chat}` : "Posted in Discord";
    if (!got && (!url || chat)) return { error: `Nobody got that. ${phones}. ${where}${where.endsWith(".") ? "" : "."}` };
    return { said: `${phones}. ${where}${where.endsWith(".") ? "" : "."}` };
  }

  private async push(key: string, phone: Phone, { title, body, kind, tag }: Omit<Alert, "memberId" | "kind"> & { kind: string }): Promise<Sent> {
    const keys = await this.pushKeys();
    const service = new URL(phone.sub.endpoint).origin;
    // Apple asks for a new token no more than once an hour.
    const kept = await this.ctx.storage.get<{ token: string; at: number }>(`push-token:${service}`);
    let token = kept && Date.now() - kept.at < 6 * 3_600_000 ? kept.token : null;
    if (!token) {
      token = await senderToken(service, phone.origin, keys, Date.now());
      await this.ctx.storage.put(`push-token:${service}`, { token, at: Date.now() });
    }
    const sent = await sendPush(phone.sub, { title, body, tag: tag ?? kind }, token, keys.publicKey);
    if (sent === "gone") await this.ctx.storage.delete(key);
    else if (sent !== "ok") console.error("Notifications:", service, sent.problem);
    return sent;
  }

  private async pushKeys(): Promise<PushKeys> {
    const kept = await this.ctx.storage.get<PushKeys>("push-keys");
    if (kept) return kept;
    // Changing these would silently cut off every phone, so only ever make one set.
    const made = await newPushKeys();
    return this.ctx.storage.transaction(async (t) => {
      const other = await t.get<PushKeys>("push-keys");
      if (!other) await t.put("push-keys", made);
      return other ?? made;
    });
  }

  async pushKey(): Promise<string> {
    return (await this.pushKeys()).publicKey;
  }

  /** Turning notifications on or off for one phone, and trying them out. */
  async phone(req: unknown, code: string, origin: string): Promise<PhoneAnswer> {
    const r = (req ?? {}) as { type?: string; endpoint?: unknown; subscription?: unknown; memberId?: unknown; wants?: unknown };
    const s = await this.saved();
    if (!s || s.source !== "api") return { error: "Notifications start once a real league is connected." };
    if (r.type === "on") {
      const sub = r.subscription;
      if (!validSubscription(sub) && !(this.env.DYNASTY_API_URL && sub)) return { error: "This browser's notifications aren't supported. Try Chrome, or Safari on an iPhone." };
      if (!s.rec.snapshot.members.some((m) => m.id === r.memberId && !m.tracker)) return { error: "That person isn't in this league." };
      const { endpoint, keys: { p256dh, auth } } = sub as Subscription;
      const key = `phone:${await fingerprint(endpoint)}`;
      if (!(await this.ctx.storage.get(key)) && (await this.ctx.storage.list({ prefix: "phone:" })).size >= MAX_PHONES) return { error: "Too many phones have notifications on." };
      const wants = (Object.keys(ALERTS) as AlertKind[]).filter((k) => Array.isArray(r.wants) && r.wants.includes(k));
      const phone: Phone = { sub: { endpoint, keys: { p256dh, auth } }, memberId: r.memberId as string, wants, recap: true, link: await fingerprint(code), origin };
      await this.ctx.storage.put(key, phone);
      return { phone: { memberId: phone.memberId, wants } };
    }
    const key = `phone:${await fingerprint(String(r.endpoint))}`;
    if (r.type === "off") {
      await this.ctx.storage.delete(key);
      return { phone: null };
    }
    const phone = await this.ctx.storage.get<Phone>(key);
    if (r.type === "test") {
      if (!phone) return { error: "Notifications are off on this phone. Turn them on again." };
      const sent = await this.push(key, phone, { title: "Notifications are on", body: `You'll hear about ${s.rec.snapshot.leagueName} here.`, kind: "test" });
      if (sent === "gone") return { error: "This phone's sign-up has expired. Reload the page and turn notifications on again." };
      if (sent !== "ok") return { error: `The test didn't go through. ${sent.problem}` };
    }
    return { phone: phone ? { memberId: phone.memberId, wants: wantsOf(phone) } : null };
  }

  private async send(url: string, content: string): Promise<string | null> {
    try {
      const res = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
        // Nobody's name can ping the server.
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      });
      await res.body?.cancel();
      if (res.ok) return null;
      return res.status === 401 || res.status === 404 ? "Discord doesn't recognise the webhook link. It may have been deleted." : `Discord answered ${res.status}.`;
    } catch {
      // The error text could include the link, which is a secret.
      return "Couldn't reach Discord.";
    }
  }

  /**
   * Something read from Dynasty API once per game update and kept. Used by the
   * other tabs, apart from the week screen, so trouble there can't affect it.
   */
  private async perUpdate<T>(key: string, syncedAt: number, fetchIt: () => Promise<{ data: T; complete: boolean }>): Promise<T | undefined> {
    const kept = await this.ctx.storage.get<Kept<T>>(key);
    if (kept?.syncedAt === syncedAt) return kept.data;
    let going = this.fetching.get(key) as Promise<T | undefined> | undefined;
    if (!going) {
      going = (async () => {
        try {
          const { data, complete } = await fetchIt();
          // Not kept when something is missing, so the next visit tries again.
          if (complete) await this.ctx.storage.put(key, { syncedAt, data } satisfies Kept<T>);
          return data;
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e);
          this.reasons.set(key, reason);
          console.error(`Dynasty API, ${key}:`, reason);
          return undefined;
        }
      })().finally(() => this.fetching.delete(key));
      this.fetching.set(key, going);
    }
    // null means the answer was "not there yet"; undefined means asking failed.
    const got = await going;
    return got ?? kept?.data ?? got;
  }

  private leagueData(rec: LeagueRecord): Promise<LeagueData | undefined> {
    return this.perUpdate("league-v4", rec.snapshot.syncedAt, () => this.askLeagueData());
  }

  async info(): Promise<Page<LeagueInfo>> {
    const s = await this.saved();
    if (!s) return { error: NOT_CONNECTED };
    if (s.source === "demo") return { page: buildInfo(s.rec, demoLeagueData(s.rec), demoWaits(s.rec), demoRecap(s.rec)) };
    const data = await this.leagueData(s.rec);
    if (!data) return { error: "Standings and schedules aren't available right now. Try again in a few minutes." };
    return { page: buildInfo(s.rec, data, await this.ctx.storage.get<WaitLog>("waits"), (await this.ctx.storage.get<RecapState>("recap"))?.shown) };
  }

  async recruiting(role: Role): Promise<Page<RecruitingInfo>> {
    const s = await this.saved();
    if (!s) return { error: NOT_CONNECTED };
    if (s.source === "demo") return { page: buildRecruiting(s.rec, demoRecruiting()) };
    const data = await this.perUpdate("recruiting", s.rec.snapshot.syncedAt, async () => {
      const [found, keys] = await Promise.all([fetchRecruiting(this.api()), this.teamKeys()]);
      return { data: toRecruiting(found, s.rec.snapshot.members, keys), complete: !found.notYet.length };
    });
    if (!data) return this.unavailable("recruiting", "Recruiting isn't", role);
    return { page: buildRecruiting(s.rec, data) };
  }

  async players(role: Role): Promise<Page<PlayersInfo>> {
    const s = await this.saved();
    if (!s) return { error: NOT_CONNECTED };
    if (s.source === "demo") return { page: buildPlayers(s.rec, demoPlayers(), role) };
    const data = await this.playersData(s.rec);
    if (!data) return this.unavailable("players-v2", "Player stats aren't", role);
    return { page: buildPlayers(s.rec, data, role) };
  }

  private playersData(rec: LeagueRecord): Promise<PlayersData | undefined> {
    return this.perUpdate("players-v2", rec.snapshot.syncedAt, async () => {
      const [found, league] = await Promise.all([fetchPlayers(this.api()), fetchLeague(this.api())]);
      const keys = new Map(league.members.map((m) => [m.team_key, String(m.user_id)]));
      const data = toPlayers(found, keys, league);
      // The next season replaces these, so the yearbook needs its own copy.
      const { leaders, weekly } = data;
      if (leaders?.boards.some((b) => b.players.length)) await this.note(parseInt(leaders.asOf), { leaders });
      if (weekly?.winners.length) await this.note(weekly.season, { winners: weekly.winners.filter((w) => w.memberId !== null) });
      return { data, complete: !!found.heisman && !!found.stats && !!found.awards };
    });
  }

  private async note(season: number, add: SeasonNotes): Promise<void> {
    if (!season) return;
    await this.ctx.storage.transaction(async (t) => {
      const kept = (await t.get<SeasonNotes>(`yearbook:${season}`)) ?? {};
      const tops = [...(kept.tops ?? []).filter((x) => !add.tops?.some((y) => y.box === x.box)), ...(add.tops ?? [])];
      await t.put(`yearbook:${season}`, { ...kept, ...add, tops });
    });
  }

  async yearbook(season: number, role: Role): Promise<Page<YearbookInfo>> {
    const none = { error: "There's no yearbook for that season." };
    const s = await this.saved();
    if (!s) return { error: NOT_CONNECTED };
    if (s.source === "demo") {
      const page = buildYearbook(s.rec, demoLeagueData(s.rec), demoHistory(), demoNotes(season), season);
      return page ? { page } : none;
    }
    const [data, history] = await Promise.all([this.leagueData(s.rec), this.historyData(s.rec)]);
    if (!data) return this.unavailable("league-v4", "The yearbook isn't", role);
    const page = buildYearbook(s.rec, data, history ?? null, (await this.ctx.storage.get<SeasonNotes>(`yearbook:${season}`)) ?? {}, season);
    return page ? { page } : data.missing?.includes(season) ? { error: "That season couldn't be loaded. Try again in a few minutes." } : none;
  }

  private historyData(rec: LeagueRecord) {
    return this.perUpdate("history", rec.snapshot.syncedAt, async () => {
      const found = await fetchHistory(this.api());
      return { data: found, complete: !!found };
    });
  }

  async history(role: Role): Promise<Page<HistoryInfo>> {
    const s = await this.saved();
    if (!s) return { error: NOT_CONNECTED };
    if (s.source === "demo") return { page: buildHistory(s.rec, demoHistory(), role) };
    const data = await this.historyData(s.rec);
    if (data === undefined) return this.unavailable("history", "League history isn't", role);
    if (!data) return { error: "Dynasty API hasn't collected league history yet. It does that weekly, so check again after the next advance." };
    return { page: buildHistory(s.rec, data, role) };
  }

  async box(id: string, role: Role): Promise<Page<BoxScore>> {
    const s = await this.saved();
    if (!s) return { error: NOT_CONNECTED };
    if (s.source === "demo") {
      const box = demoBox(s.rec, id);
      return box ? { page: box } : { error: NO_BOX };
    }
    const data = await this.perUpdate(`box:${id}`, s.rec.snapshot.syncedAt, async () => {
      const box = await fetchBox(this.api(), id, s.rec.snapshot.members);
      return { data: box, complete: !!box };
    });
    if (data === undefined) return this.unavailable(`box:${id}`, "This box score isn't", role);
    return data ? { page: data } : { error: NO_BOX };
  }

  /** User ids by the team they coach. */
  private async teamKeys(): Promise<Map<number, string>> {
    const members = await this.api().listMembers();
    return new Map(members.data.map((m) => [m.team_key, String(m.user_id)]));
  }

  private unavailable(key: string, what: string, role: Role): { error: string } {
    const why = role === "commissioner" ? ` Reason: ${this.reasons.get(key)}` : "";
    return { error: `${what} available right now. Try again in a few minutes.${why}` };
  }

  private async askLeagueData(): Promise<{ data: LeagueData; complete: boolean }> {
    const client = this.api();
    const [current, standings] = await Promise.all([fetchLeague(client), client.listStandings()]);
    const missing: number[] = [];
    const past = await Promise.all(
      current.league.seasons.filter((y) => y < current.period.season).map(async (season) => {
        // A finished season never changes, so it is only read once.
        const key = `season-v2:${season}`;
        const kept = await this.ctx.storage.get<LeagueData["seasons"][number]>(key);
        if (kept) return kept;
        const games = await client.listSchedule({ season, user_games: true }).then((r) => r.data, (e) => {
          console.error(`Dynasty API, season ${season}:`, e);
          missing.push(season);
        });
        if (!games) return null;
        const fresh = { season, games: toSeason(games, season) };
        await this.ctx.storage.put(key, fresh);
        return fresh;
      }));
    return { data: toLeagueData(current, standings.data, past.filter((p) => p !== null), missing.sort()), complete: !missing.length };
  }

  async act(action: Action | { type: "simulate"; what: string }, role: Role): Promise<Result> {
    const s = await this.saved();
    if (!s) return { error: NOT_CONNECTED };
    const now = Date.now();
    let rec: LeagueRecord;
    try {
      rec =
        action?.type !== "simulate" || s.source !== "demo" ? act(s.rec, action as Action, role, now)
        : action.what === "outage" ? { ...s.rec, snapshot: { ...s.rec.snapshot, syncFailed: true } }
        : ingest(s.rec, nextDemoSnapshot(s.rec, now), now);
    } catch (e) {
      if (e instanceof ActionError) return { error: e.message };
      throw e;
    }
    await this.ctx.storage.put("league", { ...s, rec } satisfies Saved);
    return { view: await this.viewFor(rec, role) };
  }
}

const HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  // The link is the key, so never pass it on to other sites.
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};
const ICONS: Record<string, ArrayBuffer> = { "icon-180.png": icon180, "icon-192.png": icon192, "icon-512.png": icon512 };
const LEATHER = "#6b3219";

/** Lets phones add the page to the home screen with its own icon. Each link opens itself. */
const headLinks = (base: string) =>
  `<link rel="manifest" href="${base}/manifest.json"><link rel="icon" href="${base}/icon-192.png"><link rel="apple-touch-icon" href="${base}/icon-180.png">` +
  `<meta name="apple-mobile-web-app-title" content="Dynasty"><meta name="theme-color" content="${LEATHER}">`;
const manifest = (base: string, role: Role) => ({
  name: role === "commissioner" ? "Dynasty Commissioner" : "Dynasty", short_name: role === "commissioner" ? "Commish" : "Dynasty",
  id: base, start_url: base, scope: base, display: "standalone", background_color: "#23130b", theme_color: LEATHER,
  icons: [192, 512].flatMap((n) => ["any", "maskable"].map((purpose) => ({ src: `${base}/icon-${n}.png`, sizes: `${n}x${n}`, type: "image/png", purpose }))),
});
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });

function roleFor(kind: string, code: string, env: Env): Role | null {
  // Codes that are missing or too short to be safe never match.
  const matches = (secret?: string) => !!secret && secret.length >= 16 && code === secret;
  if (kind === "l" && matches(env.LEAGUE_CODE)) return "player";
  if (kind === "c" && matches(env.COMMISH_CODE)) return "commissioner";
  return null;
}

export default {
  async scheduled(_event, env): Promise<void> {
    await env.LEAGUE.get(env.LEAGUE.idFromName("league")).tick();
  },

  async fetch(req, env): Promise<Response> {
    const [, kind, code = "", path = "", extra] = new URL(req.url).pathname.split("/");
    const role = roleFor(kind, code, env);
    if (!role || extra !== undefined)
      return new Response("Page not found. Ask your commissioner for the league link.", { status: 404, headers: HEADERS });

    const base = `/${kind}/${code}`;
    if (path === "" && req.method === "GET")
      return new Response((env.DYNASTY_API_KEY ? page : page.replace("<html ", "<html data-demo ")).replace("</title>", () => `</title>${headLinks(base)}`), {
        headers: {
          ...HEADERS,
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; connect-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        },
      });

    if (path in ICONS && req.method === "GET")
      return new Response(ICONS[path], { headers: { ...HEADERS, "content-type": "image/png", "cache-control": "private, max-age=86400" } });
    if (path === "manifest.json" && req.method === "GET") return json(manifest(base, role));

    if (path === "sw.js" && req.method === "GET")
      // The page's address has no slash at the end, so the script has to be allowed to cover it.
      return new Response(SERVICE_WORKER, { headers: { ...HEADERS, "content-type": "text/javascript; charset=utf-8", "service-worker-allowed": base } });

    const league = env.LEAGUE.get(env.LEAGUE.idFromName("league"));
    if (path === "push-key" && req.method === "GET") return json({ key: await league.pushKey() });
    if (path === "announce" && req.method === "POST") {
      if (!req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Expected JSON." }, 415);
      const body = (await req.json().catch(() => null)) as { text?: unknown } | null;
      const result = await league.announce(body?.text, role);
      return json(result, "error" in result ? 409 : 200);
    }
    if (path === "phone" && req.method === "POST") {
      if (!req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Expected JSON." }, 415);
      const result = (await league.phone(await req.json().catch(() => null), code, new URL(req.url).origin)) as PhoneAnswer;
      return json(result, "error" in result ? 409 : 200);
    }
    if (path === "view" && req.method === "GET") {
      const result = (await league.view(role)) as Result;
      return "error" in result ? json(result, 503) : json(result.view);
    }
    if ((path === "info" || path === "recruiting" || path === "players" || path === "history") && req.method === "GET") {
      const result = (await (path === "info" ? league.info() : league[path](role))) as Page<unknown>;
      return "error" in result ? json(result, 503) : json(result.page);
    }
    if (path === "yearbook" && req.method === "GET") {
      const result = (await league.yearbook(Number(new URL(req.url).searchParams.get("season")), role)) as Page<unknown>;
      return "error" in result ? json(result, 503) : json(result.page);
    }
    if (path === "box" && req.method === "GET") {
      const id = new URL(req.url).searchParams.get("id") ?? "";
      if (!/^\d{4}-\d{1,12}$/.test(id)) return json({ error: NO_BOX }, 404);
      const result = (await league.box(id, role)) as Page<unknown>;
      return "error" in result ? json(result, 503) : json(result.page);
    }
    if (path === "act" && req.method === "POST") {
      // Requiring JSON stops other sites from posting here with a plain form.
      if (!req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Expected JSON." }, 415);
      const action = await req.json().catch(() => null);
      const result = (await league.act(action as Action, role)) as Result;
      return "error" in result ? json(result, 409) : json(result.view);
    }
    return json({ error: "Not found." }, 404);
  },
} satisfies ExportedHandler<Env>;

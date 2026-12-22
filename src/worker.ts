import { DurableObject } from "cloudflare:workers";
import { DynastyClient } from "cfb27-dynasty";
import page from "../dist/app.html";
import icon180 from "../web/icons/icon-180.png";
import icon192 from "../web/icons/icon-192.png";
import icon512 from "../web/icons/icon-512.png";
import { demoBox, demoHistory, demoLeagueData, demoPlayers, demoRecruiting, demoSnapshot, demoWaits, nextDemoSnapshot } from "./core/demo.ts";
import type { BoxScore } from "./core/box.ts";
import { buildHistory, type HistoryInfo } from "./core/history.ts";
import { buildInfo, type LeagueData, type LeagueInfo } from "./core/info.ts";
import { buildPlayers, type PlayersInfo } from "./core/players.ts";
import { planPost, recapDue, type PostState } from "./core/posts.ts";
import { buildRecruiting, type RecruitingInfo } from "./core/recruiting.ts";
import { ActionError, act, buildView, ingest, newRecord } from "./core/league.ts";
import { noteWaits, type WaitLog } from "./core/waits.ts";
import type { Action, LeagueRecord, Role, View } from "./core/types.ts";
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
      update = (rec) => (rec ? ingest(rec, snapshot) : newRecord(snapshot));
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
    return role === "commissioner" ? { ...view, chat: await this.chatStatus() } : view;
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
      if (!s || !url) return;
      const state = await this.ctx.storage.get<PostState>("posts");
      const now = Date.now();
      const recap = recapDue(s.rec, state, now);
      const [top, league] = recap
        ? await Promise.all([fetchTopPlayers(this.api(), recap.games.flatMap((g) => g.box ?? [])), this.leagueData(s.rec)])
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
    if (s.source === "demo") return { page: buildInfo(s.rec, demoLeagueData(s.rec), demoWaits(s.rec)) };
    const data = await this.leagueData(s.rec);
    if (!data) return { error: "Standings and schedules aren't available right now. Try again in a few minutes." };
    return { page: buildInfo(s.rec, data, await this.ctx.storage.get<WaitLog>("waits")) };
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
    const data = await this.perUpdate("players-v2", s.rec.snapshot.syncedAt, async () => {
      const [found, league] = await Promise.all([fetchPlayers(this.api()), fetchLeague(this.api())]);
      const keys = new Map(league.members.map((m) => [m.team_key, String(m.user_id)]));
      return { data: toPlayers(found, keys, league), complete: !!found.heisman && !!found.stats && !!found.awards };
    });
    if (!data) return this.unavailable("players-v2", "Player stats aren't", role);
    return { page: buildPlayers(s.rec, data, role) };
  }

  async history(role: Role): Promise<Page<HistoryInfo>> {
    const s = await this.saved();
    if (!s) return { error: NOT_CONNECTED };
    if (s.source === "demo") return { page: buildHistory(s.rec, demoHistory(), role) };
    const data = await this.perUpdate("history", s.rec.snapshot.syncedAt, async () => {
      const found = await fetchHistory(this.api());
      return { data: found, complete: !!found };
    });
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
        : ingest(s.rec, nextDemoSnapshot(s.rec, now));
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
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; connect-src 'self'; img-src 'self'; manifest-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        },
      });

    if (path in ICONS && req.method === "GET")
      return new Response(ICONS[path], { headers: { ...HEADERS, "content-type": "image/png", "cache-control": "private, max-age=86400" } });
    if (path === "manifest.json" && req.method === "GET") return json(manifest(base, role));

    const league = env.LEAGUE.get(env.LEAGUE.idFromName("league"));
    if (path === "view" && req.method === "GET") {
      const result = (await league.view(role)) as Result;
      return "error" in result ? json(result, 503) : json(result.view);
    }
    if ((path === "info" || path === "recruiting" || path === "players" || path === "history") && req.method === "GET") {
      const result = (await (path === "info" ? league.info() : league[path](role))) as Page<unknown>;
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

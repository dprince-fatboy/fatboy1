import { DurableObject } from "cloudflare:workers";
import { DynastyClient } from "cfb27-dynasty";
import page from "../dist/app.html";
import { demoSnapshot, nextDemoSnapshot } from "./core/demo.ts";
import { ActionError, act, buildView, ingest, newRecord } from "./core/league.ts";
import type { Action, LeagueRecord, Role, View } from "./core/types.ts";
import { fetchLeague, toSnapshot } from "./dynasty-api.ts";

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

/** Dynasty API only re-serves its last sync, so asking more often gains little. */
const ASK_EVERY_MS = 2 * 60_000;

/** Holds the one league. Storage calls run one request at a time, so taps can't overwrite each other. */
export class League extends DurableObject<Env> {
  private client?: DynastyClient;
  private asking?: Promise<string | null>;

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

  /** Asks Dynasty API for news. Returns what went wrong, if anything. */
  private async ask(): Promise<string | null> {
    this.client ??= new DynastyClient({
      apiKey: this.env.DYNASTY_API_KEY!, baseUrl: this.env.DYNASTY_API_URL, timeoutMs: 8000, maxRetries: 0,
      fetch: (input, init) => fetch(input, init),
    });
    let update: (rec?: LeagueRecord) => LeagueRecord | undefined;
    let problem: string | null = null;
    try {
      const snapshot = toSnapshot(await fetchLeague(this.client), {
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
    if (rec) await this.ctx.storage.put("league", { source: "api", askedAt: Date.now(), rec } satisfies Saved);
    return problem;
  }

  async view(role: Role): Promise<Result> {
    let s = await this.saved();
    if (this.source === "api" && (!s || Date.now() - s.askedAt > (this.env.DYNASTY_API_URL ? 500 : ASK_EVERY_MS))) {
      // Everyone who opens the page at once shares one request.
      this.asking ??= this.ask().finally(() => (this.asking = undefined));
      await this.asking;
      s = await this.saved();
    }
    if (!s) return { error: "The league isn't connected yet. Try again in a few minutes." };
    return { view: buildView(s.rec, role, Date.now()) };
  }

  async act(action: Action | { type: "simulate"; what: string }, role: Role): Promise<Result> {
    const s = await this.saved();
    if (!s) return { error: "The league isn't connected yet. Try again in a few minutes." };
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
    return { view: buildView(rec, role, now) };
  }
}

const HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  // The link is the key, so never pass it on to other sites.
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });

function roleFor(kind: string, code: string, env: Env): Role | null {
  // Codes that are missing or too short to be safe never match.
  const matches = (secret?: string) => !!secret && secret.length >= 16 && code === secret;
  if (kind === "l" && matches(env.LEAGUE_CODE)) return "player";
  if (kind === "c" && matches(env.COMMISH_CODE)) return "commissioner";
  return null;
}

export default {
  async fetch(req, env): Promise<Response> {
    const [, kind, code = "", path = "", extra] = new URL(req.url).pathname.split("/");
    const role = roleFor(kind, code, env);
    if (!role || extra !== undefined)
      return new Response("Page not found. Ask your commissioner for the league link.", { status: 404, headers: HEADERS });

    if (path === "" && req.method === "GET")
      return new Response(env.DYNASTY_API_KEY ? page : page.replace("<html ", "<html data-demo "), {
        headers: {
          ...HEADERS,
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        },
      });

    const league = env.LEAGUE.get(env.LEAGUE.idFromName("league"));
    if (path === "view" && req.method === "GET") {
      const result = (await league.view(role)) as Result;
      return "error" in result ? json(result, 503) : json(result.view);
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

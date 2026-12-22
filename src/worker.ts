import { DurableObject } from "cloudflare:workers";
import page from "../dist/app.html";
import { demoSnapshot, nextDemoSnapshot } from "./core/demo.ts";
import { ActionError, act, buildView, ingest, newRecord } from "./core/league.ts";
import type { Action, LeagueRecord, Role, View } from "./core/types.ts";

interface Env {
  LEAGUE: DurableObjectNamespace<League>;
  /** Secret part of the link everyone gets. */
  LEAGUE_CODE: string;
  /** Secret part of the commissioner's link. */
  COMMISH_CODE: string;
}

type Result = { view: View } | { error: string };

/** Holds the one league. Handles one request at a time, so taps can't overwrite each other. */
export class League extends DurableObject<Env> {
  private async read(): Promise<LeagueRecord> {
    const saved = await this.ctx.storage.get<LeagueRecord>("league");
    if (saved) return saved;
    // Only a made-up league for now; the real one will be read from Dynasty API here.
    const rec = newRecord(demoSnapshot(Date.now()));
    await this.ctx.storage.put("league", rec);
    return rec;
  }

  async view(role: Role): Promise<Result> {
    return { view: buildView(await this.read(), role, Date.now()) };
  }

  async act(action: Action | { type: "simulate"; what: string }, role: Role): Promise<Result> {
    const rec = await this.read();
    const now = Date.now();
    let next: LeagueRecord;
    try {
      next =
        action?.type !== "simulate" ? act(rec, action as Action, role, now)
        : action.what === "outage" ? { ...rec, snapshot: { ...rec.snapshot, syncFailed: true } }
        : ingest(rec, nextDemoSnapshot(rec, now));
    } catch (e) {
      if (e instanceof ActionError) return { error: e.message };
      throw e;
    }
    await this.ctx.storage.put("league", next);
    return { view: buildView(next, role, now) };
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
      return new Response(page.replace("<html ", "<html data-demo "), {
        headers: {
          ...HEADERS,
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        },
      });

    const league = env.LEAGUE.get(env.LEAGUE.idFromName("league"));
    if (path === "view" && req.method === "GET") return json(((await league.view(role)) as { view: View }).view);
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

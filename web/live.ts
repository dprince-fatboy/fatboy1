// The real page: talks to the server that sent it.
import type { BoxScore } from "../src/core/box.ts";
import type { HistoryInfo } from "../src/core/history.ts";
import type { LeagueInfo } from "../src/core/info.ts";
import type { PlayersInfo } from "../src/core/players.ts";
import type { RecruitingInfo } from "../src/core/recruiting.ts";
import type { YearbookInfo } from "../src/core/yearbook.ts";
import type { View } from "../src/core/types.ts";
import { mountApp, type Backend } from "./app.ts";

const base = location.pathname.replace(/\/$/, "");

async function call<T = View>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base}/${path}`, init);
  } catch {
    throw new Error("Can't reach the league page. Check your connection and try again.");
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? "Something went wrong on the league page. Try again soon.");
  return body;
}

const backend: Backend = {
  load: () => call("view"),
  info: () => call<LeagueInfo>("info"),
  history: () => call<HistoryInfo>("history"),
  yearbook: (season) => call<YearbookInfo>(`yearbook?season=${season}`),
  box: (id) => call<BoxScore>(`box?id=${encodeURIComponent(id)}`),
  players: () => call<PlayersInfo>("players"),
  recruiting: () => call<RecruitingInfo>("recruiting"),
  act: (action) => call("act", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(action) }),
};
if (document.documentElement.dataset.demo !== undefined)
  backend.demoButtons = [
    { label: "Game sends an update", run: () => backend.act({ type: "simulate", what: "update" }) },
    { label: "Updates stop working", run: () => backend.act({ type: "simulate", what: "outage" }) },
  ];
else {
  backend.announce = async (text) =>
    (await call<{ said: string }>("announce", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) })).said;
  backend.phone = {
    base,
    key: async () => (await call<{ key: string }>("push-key")).key,
    send: (req) => call("phone", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) }),
  };
}
mountApp(backend);

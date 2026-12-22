// The made-up league with no server: everything happens in this browser.
import { demoBox, demoHistory, demoLeagueData, demoNotes, demoPlayers, demoRecap, demoRecruiting, demoSnapshot, demoWaits, nextDemoSnapshot } from "../src/core/demo.ts";
import { buildYearbook } from "../src/core/yearbook.ts";
import { buildHistory } from "../src/core/history.ts";
import { buildInfo } from "../src/core/info.ts";
import { buildPlayers } from "../src/core/players.ts";
import { buildRecruiting } from "../src/core/recruiting.ts";
import { act, buildView, ingest, newRecord } from "../src/core/league.ts";
import type { LeagueRecord, Role } from "../src/core/types.ts";
import { mountApp } from "./app.ts";

const start = (): LeagueRecord => {
  const due = new Date();
  due.setDate(due.getDate() + 2);
  due.setHours(21, 0, 0, 0);
  return { ...newRecord(demoSnapshot(Date.now())), deadline: due.getTime() };
};
let rec = start();
let role: Role = "player";
const view = async () => buildView(rec, role, Date.now());

mountApp({
  load: view,
  history: async () => buildHistory(rec, demoHistory(), role),
  yearbook: async (season) => {
    const page = buildYearbook(rec, demoLeagueData(rec), demoHistory(), demoNotes(season), season);
    if (!page) throw new Error("There's no yearbook for that season.");
    return page;
  },
  box: async (id) => {
    const box = demoBox(rec, id);
    if (!box) throw new Error("No box score for this game.");
    return box;
  },
  players: async () => buildPlayers(rec, demoPlayers(), role),
  recruiting: async () => buildRecruiting(rec, demoRecruiting()),
  info: async () => buildInfo(rec, demoLeagueData(rec), demoWaits(rec), demoRecap(rec)),
  act: async (a) => {
    if (a.type !== "simulate") rec = act(rec, a, role, Date.now());
    return view();
  },
  demoButtons: [
    { label: "Game sends an update", run: async () => { rec = ingest(rec, nextDemoSnapshot(rec, Date.now()), Date.now()); return view(); } },
    { label: "Updates stop working", run: async () => { rec = { ...rec, snapshot: { ...rec.snapshot, syncFailed: true } }; return view(); } },
    { label: "Switch commissioner view on or off", run: async () => { role = role === "player" ? "commissioner" : "player"; return view(); } },
    { label: "Start over", run: async () => { rec = start(); return view(); } },
  ],
});

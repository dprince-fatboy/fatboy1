// League history: champions and award winners since the dynasty began.
import type { LeagueRecord, Role } from "./types.ts";

export interface HistoryTeam { name: string; user: string | null }

export interface HistoryItem {
  kind: "national" | "conference" | "award";
  season: number;
  /** "Heisman Trophy", or the conference for its championship. */
  title: string;
  team: HistoryTeam;
  /** The award winner, such as "Quincy Sloan, QB". */
  winner: string | null;
  opponent: HistoryTeam | null;
  score: string | null;
}

export interface HistoryData {
  items: HistoryItem[];
  /** Everything received was from before the dynasty, by season count. */
  onlyOlder?: number;
}

interface Line { text: string; user: boolean }

export interface HistoryInfo {
  trophies: { name: string; national: number; conference: number; awards: number }[];
  seasons: { season: number; champion: string | null; national: Line[]; conference: Line[]; awards: Line[] }[];
  /** For the commissioner only. */
  note: string | null;
}

export function buildHistory(rec: LeagueRecord, data: HistoryData, role: Role): HistoryInfo {
  const hidden = new Set(rec.snapshot.members.filter((m) => m.tracker).map((m) => m.name));
  const userOf = (t: HistoryTeam) => (t.user && !hidden.has(t.user) ? t.user : null);
  const label = (t: HistoryTeam) => (userOf(t) ? `${userOf(t)} (${t.name})` : t.name);

  const counts = new Map<string, HistoryInfo["trophies"][number]>();
  for (const i of data.items) {
    const name = userOf(i.team);
    if (!name) continue;
    const c = counts.get(name) ?? { name, national: 0, conference: 0, awards: 0 };
    counts.set(name, c);
    c[i.kind === "award" ? "awards" : i.kind]++;
  }

  const line = (i: HistoryItem): Line => ({
    user: !!userOf(i.team),
    text:
      i.kind === "award" ? `${i.title}: ${i.winner ? `${i.winner}, ` : ""}${label(i.team)}`
      : `${i.kind === "conference" ? `${i.title}: ` : ""}${label(i.team)}${i.opponent ? ` beat ${label(i.opponent)}` : ""}${i.score ? ` ${i.score}` : ""}`,
  });
  const heismanFirst = (x: HistoryItem, y: HistoryItem) => Number(/heisman/i.test(y.title)) - Number(/heisman/i.test(x.title));

  return {
    trophies: [...counts.values()].sort((x, y) => y.national - x.national || y.conference - x.conference || y.awards - x.awards || x.name.localeCompare(y.name)),
    seasons: [...new Set(data.items.map((i) => i.season))].sort((x, y) => y - x).map((season) => {
      const of = (kind: HistoryItem["kind"]) => data.items.filter((i) => i.season === season && i.kind === kind);
      const [title] = of("national");
      return {
        season, champion: title ? label(title.team) : null,
        national: of("national").map(line),
        conference: of("conference").sort((x, y) => x.title.localeCompare(y.title)).map(line),
        awards: of("award").sort(heismanFirst).map(line),
      };
    }),
    note: role === "commissioner" && data.onlyOlder ? `${data.onlyOlder} seasons were sent, but none looked like part of this dynasty.` : null,
  };
}

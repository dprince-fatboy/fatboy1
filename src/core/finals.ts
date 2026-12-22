// New final scores in words, for Discord and phone notifications.
import type { Member, Side, Week } from "./types.ts";

export interface Final { text: string; /** The users who played. */ ids: string[] }

/**
 * Results not reported before. `done` holds the users already covered, and gains
 * the new ones. `results` also trusts the member list, which is only ever about
 * the current week. `esc` protects names from a chat's formatting.
 */
export function newFinals(members: Member[], week: Week, done: Set<string>, results: boolean, esc: (s: string) => string = (s) => s): Final[] {
  const label = (side: Side) => {
    const m = members.find((x) => x.id === side.memberId);
    return m ? `${esc(m.name)} (${esc(side.team)})` : esc(side.team);
  };
  return members.flatMap((m) => {
    const g = week.games.find((x) => x.home.memberId === m.id || x.away.memberId === m.id);
    if (done.has(m.id) || !(g?.played || (results && m.result))) return [];
    const ids = (g ? [g.home.memberId, g.away.memberId] : [m.id]).filter((id) => id !== null);
    for (const id of ids) done.add(id);
    if (g?.played) {
      const [w, l] = g.home.score >= g.away.score ? [g.home, g.away] : [g.away, g.home];
      return [{ ids, text: `${label(w)} ${w.score === l.score ? "tied" : "beat"} ${label(l)} ${w.score}-${l.score}` }];
    }
    // The member list can know a result before the schedule does.
    const [, wl, score] = m.result!.match(/^([WLT])\s+(.*)$/) ?? [];
    const them = g && (g.home.memberId === m.id ? g.away : g.home);
    const verb = wl === "W" ? "beat" : wl === "L" ? "lost to" : "tied";
    const me = `${esc(m.name)} (${esc(m.team)})`;
    return [{ ids, text: !wl ? `${me}: ${esc(m.result!)}` : them ? `${me} ${verb} ${label(them)} ${score}` : `${me} ${wl === "W" ? "won" : wl === "L" ? "lost" : "tied"} ${score}` }];
  });
}

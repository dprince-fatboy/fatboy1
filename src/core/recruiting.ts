// The Recruiting tab: class rankings and commitment news for the league's users.
import type { LeagueRecord } from "./types.ts";

export interface Commit {
  name: string;
  position: string;
  stars: number;
  /** National rank, or rank in the transfer portal. 0 when unknown. */
  rank: number;
  signed: boolean;
  /** The school a transfer is leaving; null for a recruit. */
  transferFrom: string | null;
  /** Known only once signed. */
  devTrait: string | null;
}

export interface NewsItem extends Pick<Commit, "name" | "position" | "stars" | "rank"> {
  /** "Week 9", or a stage such as "Signing Day". */
  when: string;
  kind: "commit" | "flip" | "decommit" | "sign";
  to: string | null;
  from: string | null;
  transfer: boolean;
}

export interface RecruitingData {
  classes: {
    memberId: string; team: string; rank: number; conference: string; confRank: number; points: number;
    total: number; five: number; four: number; three: number;
  }[];
  /** Committed or signed players by user id, best first. */
  commits: Record<string, Commit[]>;
  /** Newest first. Schools are plain names. */
  news: NewsItem[];
  /** Dynasty API hasn't collected class rankings yet. */
  waiting?: boolean;
}

export interface RecruitingInfo {
  classes: (Omit<RecruitingData["classes"][number], "memberId"> & { id: string; name: string; commits: Commit[] })[];
  news: { when: string; text: string; bad: boolean }[];
  waiting: boolean;
}

const NEWS_LIMIT = 40;

export function buildRecruiting(rec: LeagueRecord, data: RecruitingData): RecruitingInfo {
  const members = rec.snapshot.members.filter((m) => !m.tracker);
  const byId = new Map(members.map((m) => [m.id, m]));
  const owner = new Map(members.map((m) => [schoolKey(m.team), m]));
  const label = (school: string) => {
    const m = owner.get(schoolKey(school));
    return m ? `${m.name} (${m.team})` : school;
  };
  const ours = (school: string | null) => school !== null && owner.has(schoolKey(school));

  return {
    waiting: !!data.waiting,
    classes: data.classes
      .filter((c) => byId.has(c.memberId))
      // Unranked classes come through as 0 and belong at the bottom.
      .sort((x, y) => (x.rank || 999) - (y.rank || 999))
      .map(({ memberId, ...c }) => ({ ...c, id: memberId, name: byId.get(memberId)!.name, commits: data.commits[memberId] ?? [] })),
    news: data.news
      .filter((n) => ours(n.to) || ours(n.from))
      .slice(0, NEWS_LIMIT)
      .map((n) => ({ when: n.when, text: newsText(n, label), bad: ours(n.from) && !ours(n.to) })),
  };
}

export const schoolKey = (name: string) => name.trim().toLowerCase();

function newsText(n: NewsItem, label: (school: string) => string): string {
  const who = `${n.stars}-star ${n.position} ${n.name}${n.transfer ? " (transfer)" : n.rank ? ` (#${n.rank})` : ""}`;
  const to = n.to && label(n.to), from = n.from && label(n.from);
  switch (n.kind) {
    case "flip": return `${who} flipped from ${from} to ${to}`;
    case "decommit": return `${who} decommitted from ${from}`;
    case "sign": return `${who} signed with ${to}`;
    default: return `${who} committed to ${to}`;
  }
}

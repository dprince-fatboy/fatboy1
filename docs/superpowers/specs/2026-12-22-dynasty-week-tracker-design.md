# Dynasty week tracker: design

Status: approved 2026-12-22

## What it's for

A group of friends runs an online dynasty in College Football 27 on Xbox. They
want to see which users have played this week's game without turning on the
Xbox. A phone page answers that in a few seconds.

**It works if** anyone in the league can open one link and immediately see who
the league is waiting on, and how old that information is.

**It fails if** it shows out-of-date information as if it were current, or if it
needs so much upkeep that the group stops trusting it.

## What people see

```
SATURDAY LEAGUE                WEEK 6
Advance: Thu 9 PM    Updated 12 min ago
---------------------------------------
WAITING ON (2)
 ⏳ Dave   (Ohio St)  vs Iowa    not played
 🟡 Tyler  (Miami)    W 41-10    not ready yet
READY (2)
 ✅ Mike   (Texas)    W 34-27
 ✅ Chris  (Oregon)   BYE
---------------------------------------
[ I played my game ]   [ Copy reminder ]
```

- **Status.** Each user is one of: not played, played but not ready, or ready.
  Ready always counts as done, even without a game result (such as a bye).
  A user on a bye who isn't ready shows as "bye, not ready yet".
- **Autopilot.** Users on autopilot are listed separately and never counted as
  waiting. The tracking account is hidden.
- **I played my game.** The first time, you pick your name and the phone
  remembers it. You can also mark a friend. In a user vs. user game, one tap
  covers both. Tapped results say "marked by Mike" and can be undone.
- **Copy reminder.** Copies text for the group chat, such as "Week 6: still
  waiting on Dave (not played) and Tyler (needs to ready up). Advance is Thu
  9 PM."
- **Updated.** Always visible. It becomes a clear warning when the last update
  is older than the plan's schedule should allow, or when syncing has failed.

The commissioner has a second private link, which adds:

- **Set the deadline** for the next advance. Each phone shows it in local time.
- **We advanced.** Starts the new week right away instead of waiting for the
  next sync.

## Rules that matter

1. **The game's data wins over a tap once it is newer.** A tap counts until the
   next sync that happened after it. From then on the page shows what the game
   says.
2. **A tap belongs to one week.** A new week clears taps and the deadline.
3. **"We advanced" holds until the synced week changes.** Until then everyone
   shows as not played, apart from taps, and last week's results are hidden.
4. **If Dynasty API is down,** the page keeps the last good information, says
   how old it is, and taps keep working.
5. **Without Dynasty API at all,** the commissioner can enter the list of users
   and teams, and the page runs on taps and "We advanced" alone.

## Goals, non-goals, anti-goals

- **Goals:** the week screen, taps, deadline, reminder text, commissioner link.
- **Not in this version:** standings, rosters, stats, recruiting, history,
  push notifications, Discord, more than one league.
- **Never:** ask anyone for an EA or Xbox login, or connect to EA directly.

## Approaches

| Approach | Trade-off |
|---|---|
| **Own page, Dynasty API plus taps (chosen)** | Mostly automatic and keeps working if the API stops. Relies on an unofficial service. |
| Own page, taps only | Depends on nobody else, but only as accurate as people's memory. |
| Ready-made site (CFB Clipboard, Dynasty Rewired) | Nothing to build, but more to dig through, and Dynasty Rewired updates mainly after each advance. |

Building our own EA connection was ruled out: it would mean reverse-engineering
EA's servers, with constant breakage and risk to accounts.

## How it's made (builder's calls)

- **Hosting:** Cloudflare Workers with a Durable Object for storage (it handles one
  request at a time, so two taps can't overwrite each other), aiming to stay
  within the free tier. One small TypeScript app serves the page and stores taps.
- **Data:** `cfb27-dynasty` SDK, using `getLeague`, `listMembers` and
  `listSchedule({ user_games: true })`. The Worker fetches when someone opens
  the page and its copy is over two minutes old, then stores the result.
- **Secrets:** the API key stays on the server and never reaches the browser or
  the repo.
- **Access:** two long random links, one for the league and one for the
  commissioner. No passwords. Anyone with the league link can mark a game, so
  taps show who made them. Links can be replaced if one leaks. Search engines
  are told not to index the page.
- **Status logic** is one plain function, kept apart from fetching and display,
  so every rule above can be tested without a real league.

## To confirm during the free trial

The docs don't settle these, so check them against the real league before
anyone pays:

1. Games and ready status show up midweek, not only after an advance.
2. How `game_result`, `opponent` and `auto_pilot` read for a win, an unplayed
   game, a bye and autopilot. The docs type them only as text. Until confirmed,
   take results from the schedule's `played` field and scores.
3. The tracking account can be identified so it can be hidden.

## What the league has to do

- Have an open team for the tracking account, and turn on cross-play.
- Sign up for Dynasty API, invite its tracking account, and create an API key.
- Create a free Cloudflare account to host the page.

The page can be built and tried with made-up league data before any of this.

## Cost and risk

- **Dynasty API:** first two in-game weeks free, then free for one sync a day,
  $7/month for every 30 minutes, or $12/month for every 10 (paid prices include
  $2 for their tracking account).
- **Risk:** the service is unofficial. It says EA could ban linked accounts or
  shut it down. Taps are the fallback.

# Dynasty Week Tracker Implementation Plan (made-up league)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** The full week page working end to end on a made-up league.

**Architecture:** All rules live in pure functions in `src/core`. A Cloudflare
Durable Object stores one league record and runs those functions; the browser
page renders the resulting view. A second build runs the same functions in the
browser, giving a no-server preview.

**Tech Stack:** TypeScript, Cloudflare Workers + Durable Object, esbuild, vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-dynasty-week-tracker-design.md`

## Global Constraints

- API keys and league codes never reach the browser bundle or the repo.
- Names from the league are rendered as text, never as HTML.
- Never ask for an EA or Xbox login.
- Durable Object instead of the spec's D1: it handles one request at a time, so
  two friends tapping at once cannot overwrite each other.

## Review Focus

- Two people mark games at the same moment: both are kept.
- A phone left open across an advance taps "I played": rejected, not counted
  for the new week.
- "We advanced" tapped by mistake: undo restores taps and deadline.
- The deadline set after "We advanced" survives the sync that catches up.
- A tap made just before a sync that says "not played": the sync wins.

## Tasks

### Task 1: Rules (`src/core/types.ts`, `src/core/league.ts`, `test/league.test.ts`)

Produces `buildView(rec, role, now): View`, `act(rec, action, role, now): LeagueRecord`
(throws `ActionError`), `ingest(rec, snapshot): LeagueRecord`,
`reminderText(view, deadlineText)`. Tests cover each numbered rule in the spec
and each Review Focus line.

- [x] Failing tests, implement, pass, commit

### Task 2: Made-up league (`src/core/demo.ts`)

Produces `demoSnapshot(now)` and `nextDemoSnapshot(rec, now)`, which simulates
the game's next update.

- [x] Failing tests, implement, pass, commit

### Task 3: Page (`web/`, `scripts/build.mjs`)

`mountApp(root, backend)` where `Backend = { load(): Promise<View>; act(a: Action): Promise<View> }`.
Builds `dist/app.html` (talks to the server) and `dist/preview.html` (no server).

- [x] Build, screenshot at phone and desktop widths in light and dark, commit

### Task 4: Server (`src/worker.ts`, `wrangler.jsonc`)

`GET /l/:code` league page, `GET /c/:code` commissioner page, `GET .../view`,
`POST .../act`. Codes come from the secrets `LEAGUE_CODE` and `COMMISH_CODE`.
Wrong codes get 404. Every response is `noindex`.

- [x] Run under `wrangler dev`, drive with a browser: two phones tapping at
      once, commissioner actions refused on the league link, commit

### Task 5: Dynasty API connection (`src/dynasty-api.ts`, `src/worker.ts`)

`fetchLeague(client): Promise<ApiData>`, `toSnapshot(data, opts): Snapshot`.
Unknown week formats are errors, not guesses.

- [x] Tests, implement, run the server against a stand-in API, commit

## Later

Confirm field formats against the real league. Typed-in league for running
without the API (rule 5 in the spec) is not built.

# Dynasty week tracker

A phone page that shows who in our College Football 27 online dynasty has
played this week, who still needs to ready up, and when we advance.

It shows a made-up league until a Dynasty API key is added. To put it online,
follow the [setup steps](docs/setup.md). Background is in the
[design](docs/superpowers/specs/2026-12-22-dynasty-week-tracker-design.md).

## Try it on a computer

Needs Node 22.

```
npm install
npm run build        # then open dist/preview.html, no server needed
```

To run the real server locally, create a file called `.dev.vars`:

```
LEAGUE_CODE=any-16-or-more-characters
COMMISH_CODE=a-different-16-or-more
```

Run `npm run dev`, then open `/l/<LEAGUE_CODE>` for the league page or
`/c/<COMMISH_CODE>` for the commissioner page.

## Checks

`npm test` and `npm run typecheck`

## Where things are

- `src/core/league.ts`: every rule about who counts as played, ready or waiting
- `src/core/info.ts`: the League tab (standings, next week, head-to-head)
- `src/core/playoff.ts`: who would make the 12-team playoff today
- `src/core/power.ts`: how power rankings are scored, and the season story
- `src/core/waits.ts`: who was last to play each week
- `src/core/history.ts`: champions and awards, on the League tab
- `src/core/posts.ts`: what to post in Discord, and when
- `src/core/alerts.ts`: who gets which phone notification
- `src/push.ts`, `src/sw.ts`, `web/phone.ts`, `web/news.ts`: sending notifications, showing them, turning them on, and keeping them at the top of the page
- `src/core/finals.ts`: final scores in words
- `src/core/schedule.ts`: automatic advance times
- `src/core/recap.ts`: the weekly recap
- `src/core/yearbook.ts`: a season on one page
- `src/core/recruiting.ts`: the Recruiting tab
- `src/core/players.ts`: the Stats tab
- `src/core/box.ts`: reads a box score
- `src/core/demo.ts`: the made-up league
- `src/dynasty-api.ts`: turns Dynasty API data into what the page needs
- `src/worker.ts`: the server
- `web/`: the page

## Also here

`flight-emails/` is separate from the tracker: it emails cheap day trips to
Orlando. See its [setup steps](flight-emails/README.md).

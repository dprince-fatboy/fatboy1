# Orlando flight emails

Emails the cheapest same-day round trips from Houston or Shreveport to Orlando,
at about 7 AM, 1 PM and 8 PM Central. The cheapest is at the top. It runs in your
own Google account, so there is no website to host.

## Set it up

Menu names may differ a little from what's written here.

1. Make a free account at https://serpapi.com and copy your API key from the
   dashboard. Never put it in a chat or a shared file.
2. Go to https://script.google.com and start a **New project**. The emails will
   come from the Google account you use here.
3. Delete what's in the editor, paste in everything from [Code.gs](Code.gs), and
   save.
4. Open **Project Settings** (the gear) and add two **Script Properties**:
   - `SERPAPI_KEY`: the key from step 1
   - `SEND_TO`: the email address to send to. For two people, put a comma between them.
5. Back in the editor, choose **start** in the menu next to **Run**, then press **Run**.
   Google asks for permission to send email, connect to SerpApi and run on a
   schedule. It may warn that the app isn't verified, because you just made it
   yourself. Choose **Advanced** to continue.

The first email arrives within a few minutes, and the rest follow on schedule.

## Which days it checks

Friday through Monday of the first weekend at least two weeks away. Each day is
its own trip, there and back. It moves on to the next weekend by itself.

The first email checks all four days. After that, each email checks one day
fresh, the one checked longest ago, and shows the last price for the others with
the time it was checked. A price can be about a day and a half old.

## Change it

The settings are at the top of the script. Save after a change. Run **start**
again only if you change `SEND_AT`. Run **stop** to end the emails.

- `DATES`: exact days to check instead
- `DAYS_PER_EMAIL`: 4 checks every day for every email. See the cost below.
- `HOURS_IN_ORLANDO`: the least time on the ground, 4 hours to start
- `TRAVELERS`: how many adults

## What it costs

Each day checked uses two searches. Plans as of December 2026:

| `DAYS_PER_EMAIL` | Searches a month | SerpApi plan |
|---|---|---|
| 1 (as set) | about 215 | Free, 250 a month |
| 4 | about 745 | Starter, 1,000 for $25 a month |

Running **start** again uses 2 more. If searches run out, the email says so.

## Limits

- Fares come from Google Flights, not the whole web.
- To save searches, only the cheapest flight out each day gets its flight home
  checked. The other city shows a starting price, and a cheaper pair can be missed.
- Flights out must land by 2:30 PM Orlando time.

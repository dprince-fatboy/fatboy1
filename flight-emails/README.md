# Orlando flight emails

Emails the cheapest same-day round trips from Houston, Dallas and Shreveport to
Orlando at about 7 AM, 1 PM and 8 PM Central. The cheapest is at the top.
It runs in your own Google account, so there is no website to host.

## Set it up

Menu names may differ a little from what's written here.

1. Sign in at https://www.firecrawl.dev and copy your API key from the
   dashboard. Never put it in a chat or a shared file.
2. Go to https://script.google.com and start a **New project**. The emails will
   come from the Google account you use here.
3. Delete what's in the editor, paste in everything from [Code.gs](Code.gs), and
   save.
4. Open **Project Settings** (the gear) and add two **Script Properties**:
   - `FIRECRAWL_KEY`: the key from step 1
   - `SEND_TO`: the email address to send to. For two people, put a comma between them.
5. Back in the editor, choose **start** in the menu next to **Run**, then press **Run**.
   Google asks for permission to send email, connect to Firecrawl and run on a
   schedule. It may warn that the app isn't verified, because you just made it
   yourself. Choose **Advanced** to continue.

The first email arrives within a few minutes, and the rest follow on schedule.

## Change it

The settings are at the top of the script. Save after a change. Run **start**
again only if you change `SEND_AT`. Run **stop** to end the emails.

- `DATES`: exact days to check. Left empty, it checks four Saturdays starting
  about two weeks out.
- `HOURS_IN_ORLANDO`: the least time on the ground, 4 hours to start
- `TRAVELERS`: how many adults

## What it costs

Each day checked uses about 30 Firecrawl credits per email, so about 2,700 a
month at three emails a day. Prices as of December 2026:

| Days checked | Credits a month | Firecrawl plan |
|---|---|---|
| 1 | about 2,700 | more than the free 1,000 |
| 4 (as set) | about 10,800 | Hobby, 15,000 for $19 a month |

If credits run out, the email says so.

## Limits

- Fares come from Google Flights' first page of results, not the whole web.
- Houston and Dallas trips are priced as two one-way tickets. Now and then an
  airline's round trip costs less.
- For Shreveport it prices the flights home for one flight out, the cheapest that
  lands early enough, so it can miss a cheaper pair.

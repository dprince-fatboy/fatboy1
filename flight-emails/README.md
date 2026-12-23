# Orlando flight emails

Emails the cheapest same-day round trips from Houston or Shreveport to Orlando,
every morning at about 6 AM Central. It looks at every Friday through Monday in
the next 30 days, and puts the cheapest at the top. It runs in your own Google
account, so there is no website to host.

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

## What it checks

Every morning it gets a rough price for each Friday, Saturday, Sunday and Monday
in the next 30 days. Then it looks up real flights on the two cheapest days, to
make sure there is time in Orlando. Those two are at the top of the email, and
the rest of the month is listed below with rough prices.

## Change it

The settings are at the top of the script. Save after a change. Run **start**
again only if you change `SEND_AT`. Run **stop** to end the emails.

- `DAYS_AHEAD`: how far ahead to look
- `DAYS_TO_CHECK`: how many of the cheapest days get their flights looked up
- `HOURS_IN_ORLANDO`: the least time on the ground, 4 hours to start
- `TRAVELERS`: how many adults

## What it costs

Each morning uses 2 searches for Houston's month, 2 for each day looked up, and
every other morning 2 more for Shreveport's month. That is about 218 a month, and
SerpApi's free plan has 250 (as of December 2026). Running it by hand uses 6 to 8 more. If searches run out, the email says so. The next plan up is 1,000 searches
for $25 a month.

## Limits

- Fares come from Google Flights, not the whole web.
- Shreveport's rough prices can be a day old.
- Rough prices add the cheapest flight out to the cheapest flight home, even if the
  times don't work, so a real day trip can cost more.
- On the two days looked up, only the cheapest flight out gets its flight home
  checked. The other city shows a starting price, and a cheaper pair can be missed.
- Flights out must land by 2:30 PM Orlando time.

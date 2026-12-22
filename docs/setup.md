# Putting the tracker online

Do these in order. Part 1 works with the made-up league, so you can check the
page before starting Dynasty API's trial, which only covers two in-game weeks.
Menu names may differ a little from what's written here.

## Part 1: get the page online (Cloudflare)

1. Create a free account at https://dash.cloudflare.com.
2. Go to **Workers & Pages**, create a new application, and choose to import a
   GitHub repository. Pick this one.
3. Use these settings:
   - Project name: `dynasty-week-tracker`
   - Branch: the one with this code
   - Build command: `npm run build`
   - Deploy command: `npx wrangler deploy`
4. After it deploys, open the project's **Settings**, then **Variables and
   Secrets**. These are for the running page, not the build settings. Add two,
   both as type **Secret**. Use a password generator, letters and numbers only,
   at least 20 characters:
   - `LEAGUE_CODE`
   - `COMMISH_CODE` (must be different)
5. Your links are the project's `workers.dev` address followed by:
   - `/l/` and the league code, for everyone
   - `/c/` and the commissioner code, for the commissioner only

To replace a leaked link, change its code.

## Part 2: connect the real dynasty (Dynasty API)

1. Turn on cross-play in the dynasty.
2. Start the free trial at https://dynasty.prestonchoate.dev and choose **Use a
   shared account**.
3. Have the commissioner invite the account name it gives you, then pick the
   open team for it on their site.
4. Create an API key on your dynasty's page there.
5. Back in Cloudflare's **Variables and Secrets**, add:
   - `DYNASTY_API_KEY`, type **Secret**: the key. Never put it in a chat or file.
   - `TRACKER_NAME`: the tracking account's exact name, so the page hides it
   - `SYNC_MINUTES`: how often your plan updates, such as `30`. Leave it out for
     the free once-a-day plan.

The page switches from the made-up league to yours once the key is saved.

## Optional: post to Discord

Posts final scores, new weeks, a recap of the week before with power rankings, and a reminder three hours before the advance.

1. In Discord on a computer or in a browser, open the server's **Server
   Settings**, then **Integrations**, then **Webhooks**. Make a new webhook, pick
   the channel, and copy its link.
2. In Cloudflare's **Variables and Secrets**, add `DISCORD_WEBHOOK_URL`, type
   **Secret**. Never put it in a chat or file: anyone who has it can post.

A "connected" post arrives within about 5 minutes. The commissioner page says
whether posts are going through. To stop them, delete the webhook or the secret.

## Optional: notifications on phones

Nothing to set up. Each person turns them on under **Notifications** on the
**This week** tab. iPhones need the page added to the home screen first.
The commissioner page can send an announcement to every phone and Discord.
Changing a leaked code also turns off notifications for phones that used it.

## Part 3: check it before paying

- Someone plays midweek without the league advancing. Does the page show it
  after the next update?
- Does someone who readies up move to **Ready**?
- Is anyone missing, or wrongly on autopilot?
- Does a bye look right?

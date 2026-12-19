# Dibiaa Hub Discord Ticket Bot — patched build

## Ticket-flow update
- Ticket channel names now use the panel title and that panel's own counter, such as `maintenance-1`. Each new panel starts at 1; the website's **Reset ticket ID** action resets the sequence stored in its Discord panel message.
- New tickets show a welcome card plus a separate **Ticket Details** card, with close, close-with-reason, and claim controls.
- Closing asks for confirmation or a close reason, then posts a detailed **Ticket Closed** summary and the `.txt` transcript to the configured transcript channel. When the website API is available, the summary also links to the online transcript (dashboard sign-in required) and lets support staff edit the close reason.
- Opening a ticket mentions only the person who opened it. Claiming posts a visible status line without pinging roles; unclaiming removes that line and restores the Claim button.
- Closing saves a transcript to the website or a Discord backup before deleting the ticket channel. If deletion is denied after backup, the bot renames and locks the channel when permissions allow, with a specific permissions message otherwise.
- After a bot restart, close uses the welcome message attached to the button and carries that message reference through confirmation and reason forms. If that message is unavailable, it scans up to 1,000 messages. New metadata footers are compressed, and existing uncompressed footers remain supported.
- Deploy this folder with the paired website ZIP. The website API now stores the per-panel ticket number supplied by this bot. Start the service with `npm start` (`node index.js`); do not use the legacy `index.js.orig` file.

## Fixes in this build
- Adds authenticated `/guilds/:guildId/roles` and `/guilds/:guildId/members` endpoints used by the Staff & Teams page.
- Staff & Teams member lookup fetches real guild members by assigned role and returns clear errors when Discord blocks member access.
- Panel Builder selects a Support Team. All roles assigned to that team are recognized for claim/close permissions. Ticket creation does not ping support roles. Where team size permits, access is granted to individual team members so role chips do not clutter the ticket channel header.
- Supports multiple independent support teams per Discord server and multiple Discord roles inside each team.
- Improves Staff & Teams spacing, responsive layout, and form sizing.
- Panel publish no longer reports a false failure just because Render cannot call the InfinityFree API.
- Panel questions are cached in the bot when the website publishes the panel.
- The Create Ticket button opens the modal from cached panel data.
- Ticket forms open inside Discord. The form editor only offers Discord modal components: text/paragraph inputs, dropdowns, radio and checkbox groups, Discord entity selectors, file uploads, and text display. Unsupported browser-only types are removed.
- Forms allow up to five Discord modal components. File uploads support Discord's `image`, `video`, `audio`, or extension filters and up to ten files; Discord sets the uploader's file-size limit.
- Submitting the form creates a private Discord ticket channel.
- Website database sync is best-effort and logs the exact reason if InfinityFree blocks the request.
- Ticket channels are named from the panel title with a per-panel sequence, for example `maintenance-1`, `maintenance-2`.
- Each panel has its own sequence, persisted in the Discord panel message so it survives bot restarts.
- Adds a **Reset Ticket ID** action to the Panels page; the next ticket for that panel starts at #1.
- Ticket channel topics are human-readable and no longer expose raw owner/user/role/transcript IDs. Private metadata is stored in a hidden embed footer.
- Claim posts a visible status message. Unclaim removes that message and restores the Claim button.
- Close saves a transcript to the website database, configured transcript channel, or ticket opener DM before deleting the ticket channel.
- Ticket channels are named from the panel title with a per-panel sequence, for example `maintenance-1`, `maintenance-2`.
- Each panel has its own sequence, persisted in the Discord panel message so it survives bot restarts.
- Adds a **Reset Ticket ID** action to the Panels page; the next ticket for that panel starts at #1.
- Ticket channel topics are human-readable and no longer expose raw owner/user/role/transcript IDs. Private metadata is stored in a hidden embed footer.
- Claim posts a visible status message. Unclaim removes that message and restores the Claim button.
- Close saves a transcript to the website database, configured transcript channel, or ticket opener DM before deleting the ticket channel.
- Adds a Close Ticket button and optional category/support role configuration.
- Adds authenticated group-message sending and a local scheduler queue synchronized from the website's MySQL schedules. Birthday sends repeat yearly; congratulations sends once. The bot sends scheduled messages without making background requests to the InfinityFree website API. Delivery results are returned to MySQL when the Group Messages page is opened.
- Group Messages can send an uploaded image with a Hindi/English caption to a selected channel or member DM. Scheduled channel and DM messages can also include an image.
- Adds `/guilds/:guildId/message-automations/sync`, `.../results`, and `.../ack` routes. Rules are stored in MySQL by the website and synchronized to the worker; triggers include one-time date/time, ticket created/claimed/closed, member joins, and role additions. Event rules can send to a channel, a selected member, or the member who caused the event.
- Member lists and join/role triggers require the **Server Members Intent** enabled in the Discord Developer Portal. Keep the bot service online for scheduled delivery; after changing rules, opening Message Automations synchronizes them to Render.

## Render environment variables
Required:
- `DISCORD_TOKEN`
- `API_KEY` (must match `BOT_API_KEY` in the website's private `includes/config.local.php` or hosting environment)
- `WEBSITE_API_URL` (for example `https://dibiaa.free.nf/api/bot.php`)
- `DISCORD_CLIENT_ID`
- `DISCORD_CLIENT_SECRET`
- `DISCORD_REDIRECT_URI` = `https://dibiaa.free.nf/discord-callback.php` (must exactly match the Discord Developer Portal OAuth redirect URI)

Optional:
- `TICKET_CATEGORY_ID` = Discord category ID where new ticket channels should be created
- `SUPPORT_ROLE_ID` = support team role ID to grant access and mention
- `SCHEDULE_STORE_PATH` = persistent file path for the worker's synchronized schedule cache and pending results. For a Render disk mounted at `/var/data`, set this to `/var/data/scheduled-messages.json`.

## Deploy
1. Replace the current Render bot project files with this ZIP's contents. Also upload the paired dashboard ZIP's `htdocs/` files so online transcripts and the **Edit Reason** action are available.
2. Keep your secret values in Render Environment, not in source code.
3. Use Node.js 20 or newer, then install the dependencies with `npm install` (`discord.js` 14.27.0 and `@discordjs/builders` 1.15.0 provide the modal components used here).
4. Deploy the service.
5. Open Group Messages and Message Automations once after deploy so MySQL schedules and rules sync to the bot worker.
6. Re-open the Ticket Panel Builder and publish the panel again. Re-publishing is required because the bot caches the panel questions in memory.
7. Test Create Ticket. The bot should open the form and create a private ticket channel.

## Important database limitation
The logs you shared show InfinityFree returns an HTML page containing `/aes.js` to requests made from Render. InfinityFree's free-hosting security layer blocks automated/server-to-server API calls; the API key or PHP changes cannot disable this host-level protection. This build makes Discord ticket creation work without that API call being mandatory, but ticket records may not appear in the website's MySQL dashboard until the API/database is moved to a host that supports server-to-server API access or an external storage bridge is configured.

Group-message schedules are still stored in MySQL, then pushed from the website to the bot worker when the Group Messages page opens. After a bot restart or redeploy, open that page once to repopulate the worker cache. For sends across service restarts, attach a persistent Render disk and set `SCHEDULE_STORE_PATH`; the worker also needs to be awake at the scheduled time.

## Security
Your previous ZIP included credentials. Rotate the Discord client secret, database password, and API key, then update the Render environment variables and website config. Do not commit secrets to GitHub.

## Required Discord setting for live member lists
1. Open https://discord.com/developers/applications and select the bot application.
2. Open **Bot** in the left menu.
3. Under **Privileged Gateway Intents**, enable **Server Members Intent**.
4. Save changes, then restart/redeploy the Render service.
5. Confirm the bot is still in the selected server and has the required server permissions.

The bot code already requests `GatewayIntentBits.GuildMembers`; enabling the portal toggle is also required. The website's Roles endpoint does not depend on this privileged intent, but live member lists do.

## Website deployment
Upload the contents of the `htdocs/` folder to the website's `htdocs` directory, replacing the old PHP files. Keep your private `includes/config.local.php` file on the server; this update deliberately does not include real credentials. If it does not exist, copy `includes/config.local.example.php` to `includes/config.local.php` and enter your current database, Discord OAuth, and API settings.

## Important security note
The previous uploaded website configuration contained live credentials. They have been replaced with placeholders in this ZIP. Rotate the database password, Discord application client secret, and API key before deploying, then update the website's private `includes/config.local.php` and Render environment variables with the new values. Never upload `config.local.php` or `.env` into a shared ZIP or Git repository.


## 2026-12-19 patch
See the paired website `PATCH_NOTES_2026-12-19.txt` for the exact feature and deployment notes. This build records panel clicks and supports additional message automation triggers for panel publish/disable, ticket unclaim, member leave, and role add/remove.

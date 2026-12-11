# Handing Waller Leads to Waller Corporation

Today everything runs on Marty's accounts. Before the team starts on January 4, it should run on Waller's own, so
nobody depends on Marty's keys or card and nothing breaks when he steps away.

**Do the move before the team starts using it.** The team's marks, notes, outreach plans and replies live inside the
app on Cloudflare. They don't move by themselves, so moving while the app is still empty means nothing gets lost.

## What runs where today

| Piece | Where | Whose account |
|---|---|---|
| The code, and the daily run that collects, reads and researches | GitHub, `20scanlonm/waller-leads` | Marty |
| The app people sign into, and its data | Cloudflare Worker `waller-leads` | Marty |
| The sign-in (who's allowed in) | Cloudflare Zero Trust (Access) | Marty |
| Claude (reading documents, research, drafts) | `ANTHROPIC_API_KEY` in GitHub and in Cloudflare | Marty |
| Apollo (email lookups) | `APOLLO_API_KEY` in Cloudflare | Marty |
| Outlook (sending, replies) | Waller's Microsoft 365, once connected (docs/MAILBOX.md) | Waller |

## What Waller needs first

1. A **GitHub** account for the company (free), for example `waller-corporation`.
2. A **Cloudflare** account for the company (free plan is enough).
3. A **Claude (Anthropic) API** account with a card on file: console.anthropic.com. Expect roughly $5 to $15 a month
   for the daily run and drafts; the Scorecard page shows the real numbers.
4. An **Apollo** account on a paid plan if the team will look up emails (a master API key).
5. Who will be the app's **owner**: the person who approves settings, connects Outlook and adds logins.

## The move, step by step (about an hour, Marty and Waller's owner together)

1. **GitHub:** Marty transfers the repo: waller-leads → Settings → General → Danger zone → **Transfer ownership** to
   Waller's GitHub account. Keep it **private**. The history and the daily run come along.
2. **GitHub secret:** in the moved repo, Settings → Secrets and variables → Actions → add `ANTHROPIC_API_KEY` with
   Waller's own Claude key.
3. **Owner:** change `OWNER_EMAIL` and `OWNER_NAME` in `app/wrangler.jsonc` to Waller's owner, and commit.
4. **Cloudflare:** in Waller's Cloudflare account, create the app from the moved repo exactly the way it was set up
   the first time (README, "The app on Cloudflare"): project name `waller-leads`, build command `npm run build`,
   deploy command `npx wrangler deploy`, root directory `app`, preview builds off, **Protect with Cloudflare Access** on.
5. **Sign-in:** in Waller's Zero Trust, allow the team's `@wallercorporation.com` addresses, turn on One-time PIN,
   copy the application's AUD tag into a `ACCESS_AUD` variable, and change `ACCESS_TEAM_DOMAIN` in
   `app/wrangler.jsonc` to Waller's team domain (`https://<team>.cloudflareaccess.com`), and commit.
6. **Logins:** add a `MEMBERS` variable: `email:member:Name` for each person who runs outreach, `email:viewer:Name`
   for anyone who only looks, separated by commas.
7. **Keys, only after a private-window test shows the sign-in works:** `ANTHROPIC_API_KEY` and `APOLLO_API_KEY` as
   Secrets on the Worker: the first "Variables and Secrets" box at the top of its Settings page, not the box of the
   same name under Build (that one is only read during a build). `ACCESS_AUD` and `MEMBERS` go in that same top box.
   The app's own Settings page ("What's switched on") shows what the running app can see.
8. **Outlook:** follow docs/MAILBOX.md, with the redirect address of the new app.
8b. **Morning text:** follow docs/TEXTS.md (Twilio account, carrier registration, three secrets).
9. **Settings in the app:** Settings and help (top right; "Help" on a phone, then "Go to settings") → who emails and letters come from, the signature, the return
   address, who gets the Monday summary, who gets the morning text, and the monthly writing budget ($40 to start).
10. **Shut off the old copy:** Marty deletes the old Worker in his Cloudflare account and revokes his Claude and Apollo
    keys. Nothing of Waller's depends on them after step 9.

## If the move waits until after January 4

Then the app's data has to come along: leads and people added by hand, notes, outreach, replies and results. Settings and
help → **Download a backup** saves all of it as one file. An import button for the new copy still has to be built, so
ask whoever maintains the code to add it first, and don't delete the old Worker until the new one shows the same leads,
people, notes and outreach.

## Keeping it running

- **Each morning** the daily run collects new meetings, reads them, re-ranks leads and researches new ones. Its spending
  is capped: $2 for reading and $2 for research per run.
- **If a source breaks** (a town changes its website), `state/alerts.md` in the repo lists it after two failed runs,
  and GitHub emails the repo owner when a run fails. The fix is usually one line in `collectors/sources.yaml`.
- **Every two years** the Outlook client secret expires. Put a new one into Cloudflare before it does (docs/MAILBOX.md).
- **Adding a person:** add them to `MEMBERS` in Cloudflare (and to the Access policy if they aren't `@wallercorporation.com`).
- **Removing a person:** take them out of `MEMBERS`. They can't get in from that moment.
- **Broken sources:** GitHub opens an issue labeled `lead-sources` when part of the daily run breaks, and emails
  whoever watches the repository. After the move, make sure the person who looks after the app watches the new repo
  (Watch → All activity, or at least Issues).
- **Adding a town or a county:** add the source to `collectors/sources.yaml` (a town's own page takes a `town:` line
  with the town's name) and, for a new county, mark it `leads: true` in `collectors/territory.yaml`. Then open
  the Map tab (Where we look): the new place should be shaded the next time the app is built. If the name
  didn't match a real town, a yellow note at the bottom of that page says so.
- **The map's outlines** come from the Census Bureau and rarely change. Once a year: Actions tab, "Refresh map
  boundaries", Run workflow.
- **Backups:** the owner can download everything the team has entered (Settings and help → Download a backup). Worth
  doing once a month, and always before any change to the Cloudflare account.

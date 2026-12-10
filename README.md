# Waller Leads

Finds private construction projects in western Pennsylvania, West Virginia and eastern Ohio
early, from public records that the big lead services watch thinly, and helps Waller
Corporation's team turn them into conversations.

The plan behind it is the build plan doc ("Waller Early Lead System: Build Plan and Skeptic
Review"), and every source is tracked in the Waller Data Source Map sheet.

## The whole system in one picture

1. **Every morning** (GitHub Actions, `.github/workflows/collect.yml`): collect new agendas, minutes, notices and posted
   plans from county and town websites; read them with Claude; merge mentions of the same job into one project; score
   it; read owner, engineer and architect names off posted plan drawings; and research who's behind each Strong and
   Maybe lead on the web (every name with its source). Results are committed to `data/`.
2. **The app** (`app/`, a Cloudflare Worker behind Cloudflare Access) rebuilds on every commit and shows:
   Today, All leads, each lead's card (score and why, every meeting, who's behind it, Apollo email lookups),
   Outreach (Claude drafts an email, follow-up, call card and letter; a person approves once; first emails wait for a
   tap; follow-ups go a week later unless someone answers; replies are read and sorted every hour once Outlook is
   connected), and the Scorecard for Mr. Waller's 13-week test.
3. **Guides:** `docs/MAILBOX.md` (connect Waller's Outlook), `docs/HANDOVER.md` (move it to Waller's own accounts).

## The app on Cloudflare

Workers & Pages → Create → Import a repository → this repo. Project name `waller-leads`, build command
`npm run build`, deploy command `npx wrangler deploy`, root directory `app`, preview builds off, Protect with
Cloudflare Access on. Then: the Access policy (who may sign in), `ACCESS_AUD` (the Access application's AUD tag),
`MEMBERS` (`email:member:Name, ...`), and only after the sign-in works, the secrets `ANTHROPIC_API_KEY` and
`APOLLO_API_KEY`. Outlook adds `MS_CLIENT_ID`, `MS_CLIENT_SECRET` and `MS_TENANT` (docs/MAILBOX.md).

## The collectors in detail

- `collectors/` checks county and town websites and saves every new agenda, set of minutes
  and notice, with its text.
  - `collectors/sources.yaml` lists every source. Adding a town is a copy-and-edit there,
    not new code, when the town uses a website type we already handle.
  - `collectors/wl/platforms/` has one reader per type of website: `agenda_center`
    (any site whose agenda page ends in /AgendaCenter), `linked_docs` (any page that
    links to agenda files) and `page_watch` (pages that describe projects in their own
    words, like Peters Township's "Plans Under Review" or Pittsburgh's notices table).
  - Scanned PDFs and images are read with OCR, and Word files are read too. Anything that
    couldn't be read is retried on later runs.
- `.github/workflows/collect.yml` runs the collectors every morning on GitHub's computers.
  To run it now: Actions tab, "Collect public records", Run workflow.
- `data/items/` (one line per document found), `data/text/` (each document's text) and
  `state/` (what each source has already given us, and how each source is doing) are
  written by that run.

## Is everything working?

Each run's summary (Actions tab, click the run) shows a table: for each source, how many
documents it found, how many were new, and whether anything is wrong. `state/alerts.md`
lists any source that failed two runs in a row. A source that suddenly finds nothing
usually means the town changed its website; the fix is usually one line in `sources.yaml`.

## Run it on a computer

```
cd collectors
pip install -r requirements.txt
python -m pytest -q tests
python -m wl.run --only cecil-twp
```

## Rules the collectors follow

- They identify themselves honestly, wait between requests, and skip any page a site's
  robots.txt asks bots not to fetch.
- Sites that need a login, show a "prove you're human" check, or bar automated reading in
  their terms are not collected; the source map marks those.

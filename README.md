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
2. **The app** (`app/`, a Cloudflare Worker behind Cloudflare Access) rebuilds on every commit. It's built for two
   busy people on their phones, so it opens to **Today**: the next thing to do in one big block with one button,
   then a short list of what comes after it, in this order: replies, public meetings this week, plans to look over
   and emails to send, calls, texts, letters and check-ins that are due, leads with nothing planned, then at most 3
   new leads a day.
   Finishing one goes straight to the next. The tabs (Today, Leads, People, Results, Map) sit along the bottom on a
   phone and across the top on a wider screen; an orange count on Today says how many things are waiting.
   - **New lead:** its page starts with the short version, all from what the daily run saved (`app/public/brief.js`):
     where it stands (the newest record, flagged if it was turned down, withdrawn or put off), why it got its label
     (the scoring reasons in plain words, good and bad apart), and who's behind it (the research summary, with its
     phone numbers tappable). Then "Go after it" or "Not for us", and "Had Waller heard of this?" (for the Scorecard).
     Going after it has Claude write every piece a plan can use for the best contact it found: the first email, a
     follow-up, a last email, a call card, a short text and a letter.
   - **Outreach plans** (`app/public/campaigns.js`, one list used by the server and the pages): a plan is a short list
     of steps with a day on each. **Email first** (email, call in 3 days, a text if nobody picks up, follow-up email,
     another call, a last email; about three weeks), **Call first**, **Light touch** and **Letter first**. The app
     suggests one from what it knows about the person; the "look it over" page shows the plan's dated steps and lets
     the person pick another. A step that can't be done (a call with no number, a text to a line with an extension) is
     left out. Starting a plan lays out every step (`steps` rows, `planned`), and opens the first; each later step opens
     when the one before it is finished, that many days on, never on a weekend or a big holiday. Only one step of a
     plan is open at a time, and it shows on Today on its day.
     - A plan **stops by itself** when the person answers: a call where someone talked, an email reply (anything but
       an out-of-office), or a tap on "Meeting set" and the other stage buttons. The steps still to come are dropped and
       the app asks a person what's next. A bounce drops only the plan's emails. When a plan runs out with no answer,
       a check-in comes up two weeks later.
     - **Emails** are laid out like an email, with the facts to check beside Send; Shorter / Friendlier / More direct
       rewrite the first one. Send holds an email 10 minutes (Undo) and then sends from Outlook, or opens it in the
       person's own mail app until Outlook is connected. Later emails wait for one tap on their day, or go by
       themselves once the owner turns on automatic sending.
     - **Calls:** tap-to-call, what to say, then one tap for how it went.
     - **Texts are never sent by the app.** A text step comes right after a call nobody picked up; the app writes the
       text and opens the person's own Messages app (an `sms:` link), and they tap send. US carriers and the federal
       texting law expect the receiver's OK before a business texts them automatically, so this stays a person's
       own message. Twilio is used only for the morning text to Waller's own staff.
     - To change a plan or add one, edit `PLANS` in `app/public/campaigns.js`; `app/tests/campaigns.test.mjs` checks
       the list (for one, that a text only ever follows a call on the same day).
   - **Each lead** being chased shows what to do next, then **the plan** (what's been done, by whom and when, what's
     next, and what's still to come), then one **History**: public meetings, decisions, every email and reply with
     its text, calls, texts, and notes (including calls and meetings logged by hand), under a one-line count
     ("2 emails, 1 call and 1 text so far. No answer yet.").
   - **People:** everyone on the leads that matter, from research, plan drawings, meeting documents, outreach and people
     added by hand. The same email is the same person; the same name at two different firms is only flagged "maybe
     the same". Before a second email to someone who already heard from Waller about another job, the app says so and
     offers one note about both jobs.
   - **Leads** (search covers people, firms, phone numbers and notes; **Add a lead** for jobs Waller heard about
     another way), **Results** (the Scorecard for Mr. Waller's 13-week test, plus recent activity), and **Settings and
     help** (top right, "Help" on a phone, including Download a backup). A lead's back link returns to the list it
     was opened from, at the place that list was left.
   - **Leads added by hand** live in the app's own storage (never `data/projects.json`, so the daily run can't touch
     them), get ids starting with `m`, and are counted apart on Results so they never count as found by the app. Adding
     one checks for close matches first, and a found lead that looks like one added by hand offers "Same job: join
     them".
   - **Where we look** (the Map tab, with links on Leads and Results): a map of every county in Waller's range
     and every town the app reads, shaded by how closely each is watched: a town read directly, a county plan list,
     news or a state list only, not watched yet. Tap a county, then a town, to see what's read there, when each source
     last worked and the leads it found. Nobody draws it: it comes from `collectors/sources.yaml`,
     `collectors/territory.yaml` and the daily run's health check, so adding a source changes the map.
   - Writing that people ask for stops at a monthly cap ($40 to start, set in Settings). Until `ANTHROPIC_API_KEY`
     is added to the Worker, the app says "Writing is switched off" wherever it would write, and Settings shows what's
     switched on and how to switch the rest on.
   - **Size and lanes** (`collectors/wl/size.py`): every lead gets a size (a stated dollar figure, a cost a news page
     gives, or square feet x a typical cost per square foot, shown as a range) and a lane: **public** (school districts,
     towns, counties, authorities; they go to the low bidder, so the app says "Watch for the bid") or **private** (go
     after it). The cost-per-square-foot table is a rough rule of thumb for Waller's estimator to check.
   - **Updates:** a new meeting record on a lead someone is watching or going after shows up on Today.
   - **Do not contact:** "no thanks" / "not interested" replies, or a tap on a person's page, stop all outreach to
     that person on every lead; the server refuses to write or send to them. Outreach emails end with Waller's postal
     address and a plain opt-out line.
3. **Prompts:** a morning text on weekdays (Twilio, `docs/TEXTS.md`) and the Monday summary email (Outlook).
4. **When something breaks:** the daily run keeps one GitHub issue (label `lead-sources`) up to date: opened when a
   source fails several runs in a row or a step fails, closed when it works again. GitHub emails the repo's watchers.
   The same list shows on the Results page and at the bottom of the Monday summary.
5. **Guides:** `docs/MAILBOX.md` (connect Waller's Outlook), `docs/TEXTS.md` (the morning text), `docs/HANDOVER.md`
   (move it to Waller's own accounts).

## The app on Cloudflare

Workers & Pages → Create → Import a repository → this repo. Project name `waller-leads`, build command
`npm run build`, deploy command `npx wrangler deploy`, root directory `app`, preview builds off, Protect with
Cloudflare Access on. Then: the Access policy (who may sign in), `ACCESS_AUD` (the Access application's AUD tag),
`MEMBERS` (`email:member:Name, ...`), and only after the sign-in works, the secrets `ANTHROPIC_API_KEY` and
`APOLLO_API_KEY`. All of these go in the **first** "Variables and Secrets" box on the Worker's Settings page. A second
box with the same name sits further down under Build; it's only read while the app is being built, so a key saved
there never reaches the running app (the app's Settings page shows what the running app can see). Outlook adds `MS_CLIENT_ID`, `MS_CLIENT_SECRET` and `MS_TENANT` (docs/MAILBOX.md); the morning text
adds `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM` (docs/TEXTS.md).

## How the app looks

Everything about the look is in three places, with no build step:

- `app/public/app.css` starts with a short list of names (`--deep`, `--yellow`, `--flag`, `--display` and so on) for
  every color, typeface and corner size. Change a name's value there and the whole app follows; nothing else in the
  file uses a color directly except the map's shades and the fit words. The idea is a jobsite on paper: graphite and
  hard-hat yellow, headings and buttons in a narrow sign-lettering face. Yellow means "press this"; anything picked
  (a filter, a stage) is solid graphite; orange is in one place only (the count of things to do).
- `app/public/fonts/` holds that face, Barlow Semi Condensed (two weights, about 46 KB, with its license). It's
  served by the app itself, so nothing is fetched from another company's servers. Body text uses the phone's or
  computer's own typeface.
- The small line drawings (tabs, phone, envelope and so on) are the `IC` list near the top of `app/public/app.js`;
  the five in the tabs are written into `app/public/index.html`. `favicon.svg` and `apple-touch-icon.png` are the
  app's icon in a browser tab and on a phone's home screen.

The rules the screens follow (from the Dec 2026 redesign): one loud button per screen; anything tappable is at least
44px tall and the main buttons 56px; body text 17px; fit and status are always a word, never a color alone; the
layout doesn't move between updates. Text is at least 4.5 to 1 against what's behind it, and the outline of a
yellow button or a box to type in is at least 3 to 1, so check again if a color changes. The map keeps its own
blues (darker = watched more closely); if they change, re-check them as a light-to-dark scale (the three shades are
in `app.css` under "Where we look"). The blue set of colors that was considered instead is written down in the
project notes ("Waller Leads new look").

## The collectors in detail

- `collectors/` checks county and town websites and saves every new agenda, set of minutes
  and notice, with its text.
  - `collectors/sources.yaml` lists every source. Adding a town is a copy-and-edit there,
    not new code, when the town uses a website type we already handle. A town's own page
    takes a `town:` line with the town's name, which is how the map knows which town to shade.
  - `collectors/territory.yaml` lists the counties in Waller's range, which of them become
    leads, and which the weekly news sweep searches. The matcher, the sweep and the map all read it.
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

## The map's outlines

`app/public/geo/territory.json` holds the county and town outlines for the "Where we look" map. `app/scripts/geo.mjs`
builds it from the Census Bureau's boundary files, and GitHub runs that whenever `collectors/territory.yaml` changes.
Town borders rarely move; to refresh them by hand (once a year is plenty): Actions tab, "Refresh map boundaries",
Run workflow. If a source's `town:` line doesn't match a real town in its county, the map page tells the owner and
leaves that source off. `cd app && npm test` checks the same thing before a change goes out.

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

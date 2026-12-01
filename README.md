# Dev Toolbox

A browser extension holding small, switchable tools. Click the toolbar icon to
open the popup and toggle each tool on or off; changes apply to open tabs
immediately. The gear icon opens Settings (shared GitHub token + per-tool options).

| Tool | What it does |
|---|---|
| PR approvals | Approval / changes-requested / pending-review counts on GitHub PR lists |
| Review timer | Times each PR review, bills it to the `AB#` VSO in the title, lists it on your time entry page to fill in |

## Install

It isn't on the browser stores; you load it straight from this folder.

1. Get the code:
   ```
   git clone https://github.com/daniel-law-hot/github-pr-approvals.git
   cd github-pr-approvals
   ```
2. Open `edge://extensions` (Chrome: `chrome://extensions`).
3. Turn on **Developer mode** (Edge: bottom-left; Chrome: top-right).
4. Click **Load unpacked** and pick the `github-pr-approvals` folder.
5. Pin it: click the puzzle-piece icon in the toolbar, then the pin next to
   **Dev Toolbox**. Clicking it opens the popup with the tool toggles.
6. Click the gear in the popup to open **Settings**:
   - **GitHub connection** (needed by PR approvals): paste a personal access
     token, **Test token**, **Save**. See [Token setup](#token-setup).
   - **Azure DevOps connection** (needed by the review timer's billing-VSO
     lookup): enter your organisation URL (`https://dev.azure.com/<org>` or
     `https://<org>.visualstudio.com`), sign in to ADO in the same browser,
     then **Test connection** with the token box empty. Only add a PAT
     (`Work Items: Read`) if that fails.
   - **Review timer**: change the weekly reset if Monday 10:00 doesn't suit.
7. Open or refresh <https://github.com/pulls>, a PR page, and your time entry
   page (`Timesheet/EditTime.aspx`).

The browser may ask you to approve access to github.com, api.github.com,
Azure DevOps (dev.azure.com / *.visualstudio.com) and the time entry page:
those are the only sites it touches.

### Updating

```
git pull
```

then click the reload icon on the Dev Toolbox card in `edge://extensions`.
Open GitHub and time entry tabs pick up the new version by themselves; settings,
tokens and logged review time are kept.

## Architecture

```
manifest.json
background/service-worker.js   routes "<owner>:<action>" messages to tool modules, seeds settings
shared/registry.js             tool catalogue (id, name, description, defaults) - pure metadata
shared/settings.js             storage helpers + install-time migration
shared/github.js               GraphQL client + token (service worker only)
shared/ado.js                  Azure DevOps client - session cookies or optional PAT
shared/tool-runtime.js         content-side switch: ToolRuntime.define(id, { start, stop })
popup/                         toolbar popup - one toggle row per registry entry
options/                       settings page - #github section + one <section id="<tool>"> each
tools/<id>/                    each tool's content.js / content.css / background.js
```

Storage (`chrome.storage.local`): `tools` is `{ [id]: boolean }`, `githubToken`
and `adoToken` are shared, and a tool's own settings are prefixed with its id (pr-approvals
predates that and uses bare `metaSelector` / `debug`).

### Adding a tool

1. Add an entry to `shared/registry.js` - it appears in the popup automatically.
2. Create `tools/<id>/`.
3. Page-side code: add a `content_scripts` entry in `manifest.json` loading
   `shared/tool-runtime.js` **then** `tools/<id>/content.js`, and call
   `ToolRuntime.define('<id>', { start, stop })`. `stop()` must undo everything
   `start()` did, because toggling happens on live pages.
4. Service-worker code: export `handlers` (`{ '<id>:<action>': fn }`) from
   `tools/<id>/background.js` and add it to `MODULES` in `background/service-worker.js`.
5. Settings: add `<section id="<id>">` to `options/options.html`, wire inputs
   in `options/options.js`, and set `hasOptions: true` in the registry.

## Review timer

**On GitHub.** While a pull request page is visible, and you've touched the
mouse/keyboard/scroll in the last 5 minutes, a timer runs for that PR. The
total is kept per PR (across tabs and reloads) in the service worker. Opening
**Review changes -> Finish your review** adds a bar above Cancel / Submit:

```
(clock) 23m 10s  -> log 0.5h  to AB# [109406]          [x] Log time
```

The VSO comes from `AB#<n>` in the PR title and can be edited. The bar then
looks the ticket up in Azure DevOps and, if `Custom.BillingVSOnumber` is set,
shows `-> bills to AB#<billing>`; that's where the time goes. Untick
*Log time* to submit without logging. Clicking **Submit review** (or
Ctrl+Enter) stores an entry rounded **up** to the next 15 minutes and resets
that PR's timer.

**On the time entry page** (`Timesheet/EditTime.aspx`). A panel bottom-right
lists the week's reviews, one row per PR per day, two lines each:

```
org/repo#43 (4m 45s)                    Wed, 2 Dec
AB#123456 [added]                          1 review  [Fill 0.25h] [copy]
```

- The PR title is in the row's hover tooltip. Pills after the `AB#` give the
  status: *added*, *filled*, *no row* (no timesheet row for that VSO).
- The `AB#` is where the time bills: the ticket's **billing VSO** if it has one
  (shown with `via AB#<ticket>`), otherwise the ticket.
- **Fill** adds the rounded hours to that VSO's row on that day (it adds to
  whatever is already there). Nothing is saved: you still click **Save
  Timesheet**, and that click marks the filled rows as *added* (**Undo**
  reverses it).
- **Copy** copies the rounded hours (e.g. `0.25`) for typing in by hand.
- The **pen** (left half of `[✎|Fill]`) turns it into `[Save| 0.5 h |✕]`: type e.g. `0.5`, Enter or
  **Save** to keep it, Esc to cancel. Fill and Copy then use that figure and the
  row gets an *edited* pill (hover shows the original). Save an empty box to go
  back to the rounded actual time.
- **Add row** appears on *no row* rows: it types the VSO into the page's own case
  number box and clicks **Add Task**, exactly as you would. The page posts back,
  the row appears, and **Fill** takes over. It refuses while the grid has
  unsaved hours (the postback would drop them) - Save Timesheet first.
- Otherwise a row says why it can't be filled: the week is submitted, the review belongs to another week (with **Open week**), or the
  billing-VSO lookup failed (with **Retry**; it's also retried every time the
  panel refreshes, and such rows can't be filled onto the ticket by mistake).

Azure DevOps lookups go to the organisation set in Settings and use your
browser's ADO sign-in by default; Settings -> Azure DevOps connection takes an optional PAT
(`Work Items: Read`) and has a **Test connection** button.

Entries and running timers older than the most recent weekly reset are
deleted, added or not. The reset defaults to **Monday 10:00** and is set under
Settings -> Review timer.

**Extension reloads.** On reload the service worker re-injects content scripts
into open GitHub / time entry tabs; the old copies detect they've been cut off
(`shared/tool-runtime.js` watchdog), remove their UI, and hand any unsaved
seconds to the new copy through page `localStorage`.

## PR approvals

Adds an approvals count to every pull request row on <https://github.com/pulls/inbox>,
alongside the existing Awaiting Approval / Checks / Comments data.

Each row gets a pill like:

- `✓ 3  👁 0` — three approvals, no reviews still requested
- `✓ 1  ✗ 2  👁 1` — one approval, two reviewers requesting changes (red border), one review still requested
- `✓ 0  👁 2` — nobody has reviewed yet, two reviews still requested
- Green fill when GitHub's own review decision is `APPROVED`

Hovering the pill shows who approved and who is blocking.

## Why it needs a token

The approvals count simply is not in the inbox page's HTML — GitHub renders the
review *decision*, never the tally. The extension reads it from the GitHub
GraphQL API instead, batching every PR visible on the page into a **single**
request (roughly one API point per page view, out of 5,000 per hour).

The token lives in `chrome.storage.local` for this browser profile and is only
ever sent to `api.github.com`. It stays in the service worker — the content
script running on github.com never receives it.

## Token setup

**Fine-grained** (preferred) — Settings → Developer settings → Personal access
tokens → Fine-grained tokens. Grant the repos you review:

- `Pull requests: Read-only`
- `Metadata: Read-only`

**Classic** — tick `repo` (or only `public_repo` if every repo you review is public).

If your organisation enforces SAML SSO, open the token in the token list and
choose **Configure SSO → Authorize** for that org. Without it every lookup
returns 403.

## Where the badge goes

On the inbox each row has a metadata container holding three columns:

```
li
|-- Title-module__container            title + trailing badges
|-- LeadingContent / MainContent       icon, repo, author, updated
`-- MetadataContainer
    |-- ...statusColumn                "Awaiting approval"
    |-- ...checksColumn                1/1
    |-- ...commentsColumn              comment count
    `-- .ghpr-column                   <- approvals, added here
```

The new column clones the Comments column's class list at runtime rather than
hard-coding it, so it inherits GitHub's width, font and alignment - and keeps
working when the hashed class names change next release. The same trick adds an
"Approvals" header: any element carrying the comments-column class that is *not*
inside a list item is treated as the header cell and cloned.

If a future redesign moves things, Settings -> PR approvals has a
**Badge placement selector** that overrides the container lookup, plus a debug
toggle that logs each detected row to the page console (F12).

## Notes and limits

- Results are cached for 60 seconds per PR, so React re-renders and scrolling
  don't re-hit the API.
- Approvals are counted from `latestOpinionatedReviews`, i.e. the most recent
  opinionated review *per reviewer* — the same basis GitHub uses. Stale and
  dismissed reviews aren't counted.
- A PR you can't see through the token's permissions shows a red `!` with the
  reason in the tooltip.
- It also runs on repo-level PR lists (`github.com/owner/repo/pulls`).

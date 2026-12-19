# Personal site

GitHub Pages builds the root of `main` with Jekyll. The activity workflow runs every
twelve hours and can also be run manually from Actions. It collects public GitHub
activity, RSS blog posts, and optionally X posts and reposts. No visitor-side API calls.

## Optional paid X feed

Create an X developer app owned by the account `judahgabriel`, with read access and
OAuth 1.0a user-context credentials. Add these **repository Actions secrets**:

- `X_API_KEY`
- `X_API_SECRET`
- `X_ACCESS_TOKEN`
- `X_ACCESS_TOKEN_SECRET`

Set **repository Actions variable** `X_USER_ID` to the account's numeric ID (not its
handle). Obtain it once with an authenticated, OAuth-signed
`GET https://api.x.com/2/users/by/username/judahgabriel` request in your API client.
This lookup may be billed. Do not commit credentials or put them in the variable.
The scheduled job never calls a user-lookup endpoint.

Without all five settings, X is skipped and the other feeds continue working.
Setting them enables paid reads on the next scheduled or manual refresh.
Authentication, credit/rate-limit, and network failures preserve cached X items.

The job makes **at most one timeline request per run**, with `max_results=10`,
excluding replies but including reposts. It stores the newest event ID in
`_data/activity.json` and sends `since_id` thereafter; do not delete that cursor
unless you intend to fetch/bill recent posts again. It retains up to 30 X items.
It does not paginate: if more than 10 events arrive between runs, older unseen
events may be skipped. Expansions retrieve original repost text without a second
request; repost links open the original post on X.

At the published Owned Read rate of **$0.001 per returned post**, 2 runs/day with
10 timeline posts/run is about **$0.60 per 30-day month** before other charges.
With incremental reads and less activity, it should be lower. X also lists
“Media Metadata: Read” at **$0.005 per resource**, but its documentation does not
clarify whether media objects returned through these timeline expansions incur
that separate charge. Monitor the X developer console after refreshes. This is
an estimate, **not a spending cap**; pricing, deduplication, and app eligibility
can affect the bill. Configure spending controls/credits in the X developer
console.
See [X pricing](https://docs.x.com/x-api/getting-started/pricing).

Use Node.js 22.12 or later. Run `npm ci` and then `npm test` for regression tests.

## Facebook activity

A Copilot session automation checks the public profile at
<https://www.facebook.com/judahgabriel/> every 24 hours. It publishes new posts
authored by the profile owner, not comments, with their full text, original dates,
images, and links. This is separate from the existing 12-hour Actions refresh.
The computer hosting that session must be available; Facebook may require manual
sign-in. No Facebook credentials are stored in this repository or automation.

Browser-verified posts live in `_data/facebook.json` as an `items` array. Each
capture has a canonical profile post `url`, timezone-qualified `created_at`,
`title` (full text, or null for image-only posts), and `media` array. Images have
`url`, `width`, `height`, and descriptive `alt_text`; save the image itself under
`assets/facebook/` and use `/assets/facebook/filename.png` (or `.jpg`, `.jpeg`,
`.webp`) rather than expiring Facebook CDN URLs. Videos link to the original post.

The collector validates this source, deduplicates by post ID, and retains the
latest 30 Facebook posts. Run `node scripts/fetch-activity.mjs` after updating it.
The scheduled Actions refresh merges these entries with the other feeds; an
invalid or unavailable source preserves cached Facebook activity and logs a
warning. A blocked or incomplete browser capture must leave the source unchanged.
Automated publication commits only intended source, image, and generated-feed
files, preserves concurrent remote updates, and verifies the live Pages build.

## Automatic Kineti blog crossposting

The existing 12-hour activity workflow also publishes X and Facebook entries to
<https://blog.judahgabriel.com/> when their `title` contains `#kineti`
(case-insensitive) and their original `created_at` is **strictly after
`2026-12-18T00:00:00.000Z`**. Matching entries already in the feed after that
cutoff are eligible on the first run. Publishing runs only on `main`, not on
feature branches, and creates live posts rather than drafts.

Each source entry becomes a blog post with a short AI-generated title
(aiming for 5-8 words, at most 60 characters), available feed text, images with alt text, original
timestamp, and a link back to the source. The `#kineti` marker is removed from the
blog text. Facebook images use their permanent public GitHub Pages URLs; X images
use the image URLs supplied by X. Videos and animated GIFs use their available
preview image linked to the original post, not a copied video file. Text is
escaped before conversion to HTML; links and paragraph breaks are preserved
where available in the feed. X's existing collector normalizes whitespace and
limits text to 1,000 characters, so crossposting cannot restore text it omitted.

### Short titles with GitHub Copilot

The publisher uses the pinned Microsoft Copilot SDK and `claude-haiku-4.5` to
summarize the source text and available image descriptions. It sends no image
files or Blogger credentials. The model has no tools, repository context, or
access to the publishing environment; its runtime uses an isolated temporary
directory and a restricted environment. The full post body and media are
unchanged. Existing published posts are not retitled.

The workflow grants `copilot-requests: write` and supplies its built-in
`GITHUB_TOKEN`, so **no additional Actions secret is needed**. Copilot access
and usage allowance must be available to the repository owner; inference counts
against that owner's Copilot usage. See
[Copilot CLI in GitHub Actions](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli-in-actions).
For local publication, also run `npm ci` and set `GITHUB_TOKEN` to a supported
Copilot-authorized token; do not put it in a file or command-line argument.

Generated titles are validated and saved in the queue before Blogger is called.
Retries reuse the saved title instead of generating another. Failed generation
or invalid output leaves the entry queued and fails the publishing step visibly;
there is no fallback to the long opening sentence. Already-published entries
and posts recovered from Blogger require no model call.

### One-time Blogger authorization

Configure these **repository Actions secrets**; never put tokens in a commit,
Actions variable, workflow output, or chat:

- `BLOGGER_CLIENT_ID`
- `BLOGGER_CLIENT_SECRET`
- `BLOGGER_REFRESH_TOKEN`

In your Google Cloud project, enable **Blogger API v3** and configure the OAuth
consent screen for your own use. Use an OAuth client and authorize the Google
account that can publish to this blog with the scope
`https://www.googleapis.com/auth/blogger` and **offline access**, obtaining a
refresh token. The publisher discovers and verifies this specific blog by URL;
no blog ID setting is needed.

One option for the one-time exchange is Google's
[OAuth 2.0 Playground](https://developers.google.com/oauthplayground/). Create a
**Web application** OAuth client with
`https://developers.google.com/oauthplayground` as an authorized redirect URI.
In the Playground settings, select **Use your own OAuth credentials**, enter that
client's ID and secret, and use offline access. Authorize the Blogger scope and
exchange the authorization code for tokens. Store the client ID, client secret,
and refresh token as the three secrets above; the short-lived access token is
not needed. Use your own client rather than the Playground's default credentials.
Google consent apps left in **Testing** generally issue refresh tokens that
expire after seven days for this scope; configure an appropriate production
consent setup for unattended use. Follow Google's consent/verification
requirements for your app.

After merging this change and configuring the secrets, run **Refresh activity**
from Actions on `main` for the first publication, or wait for its schedule.
Missing or expired authorization fails the publishing step visibly, while the
workflow still saves activity updates and queued work.

### Publication records and recovery

`_data/blog-publications.json` is the durable queue and publication record.
Existing eligible entries are queued **before refreshing the rolling feed**, and
new entries are queued before authorization, so refresh pruning or an
authorization failure does not lose them. Queue-only capture can also be run
locally without credentials using `node scripts/publish-kineti.mjs --queue-only`.
Successful entries store
their Blogger ID, blog URL, source URL, and generated headline when available.
Older publication records without headlines remain valid. Posts are labelled `kineti-crosspost`;
the publisher checks **all pages** of live posts with that label for their
complete original-source footer at the end of the body before inserting. Do not remove the label/footer or reset
publication records: those are the duplicate-recovery mechanisms. X and Facebook
are separate source entries, even if they contain the same text.

Before each insert, the publisher checkpoints the entry as `pending`. A confirmed
client rejection (for example HTTP 403 or 429) restores it to `queued` for a later
run. A timeout, server error, or malformed success leaves it `pending`, since
Blogger might already have created the post. On the next run, a matching live
post is recorded without reinserting. If no match is found, the job stops with a
manual-verification error rather than risking a duplicate.

For an unresolved `pending` entry, inspect Blogger's live posts, drafts, and
scheduled posts for that entry's source URL. If the post exists, publish it with
its `kineti-crosspost` label and original-source footer intact, then rerun the
workflow. Only after confirming that no post was created, change that entry's
`status` from `pending` to `queued`, commit the state file, and rerun. Do not
delete the entry. Corrupt or missing state files fail closed.

The workflow commits both the activity feed and publication records even after a
publisher error, then reports the job as failed. If the runner is terminated or
the commit/push fails after an insert, local checkpoints may not reach GitHub;
check Blogger before rerunning an uncertain publication. Blogger does not offer
an insert idempotency key, so this cannot promise exactly-once delivery across a
lost checkpoint and an unobservable remote write.

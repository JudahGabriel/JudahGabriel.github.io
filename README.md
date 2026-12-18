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

Run regression tests with `node --test scripts/*.test.mjs`.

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

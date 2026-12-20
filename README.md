# Produce Intelligence

Personal website: a React + Vite single-page app served by a Cloudflare Worker.

## Layout

```
src/
  main.jsx, App.jsx, index.css   entry point, routes, global styles
  site/                          the main website (everything inside the sidebar Layout)
    Layout.jsx, SocialIcons.jsx, styles.js
    HomePage.jsx, SlidesPage.jsx, JustForFunPage.jsx
    assets/                      images and papers used by the pages
    presentations/               every PDF here is listed on /Slides automatically
  projects/                      the Just For Fun projects: standalone, full-screen pages
    shared/                      drawing canvas, cursors, score graph, and sending drawings to be scored
    DrawTheThing/
    RateThatHog/
worker/                          Cloudflare Worker: /api/* for the Just For Fun projects, static assets otherwise
  daily-words.json               Draw The Thing's daily words, in order from FIRST_DAY in index.js (generated)
migrations/                      D1 tables (Draw The Thing's daily attempts, results and shared drawings)
vite-plugins/                    build-time PDF thumbnails for /Slides
scripts/word-list/               builds worker/daily-words.json (Draw The Thing's daily and bonus words)
```

## Scripts

- `npm run dev` – local dev server (the `/api/*` routes need the Worker, so the games can't score drawings here)
- `npm run dev:worker` – builds, then serves it with the Worker and a local database on http://localhost:8787 (needs `.dev.vars`, see below)
- `npm run build` / `npm run lint`
- `npm run deploy:dev` – deploy to dev.produceintelligence.co.nz
- `npm run deploy` – deploy to produceintelligence.co.nz

## Scoring and rate limiting

Every score is a paid call to Jev, so the worker only scores drawings from a session that passed a
[Turnstile](https://developers.cloudflare.com/turnstile/) check (a cookie, good for 24 hours), at
most 50 per 10 seconds per session (the `JEV_LIMITER` rate limit binding in `wrangler.jsonc`), and at
most 10,000 per session in all (`SESSION_JEV_CALLS` in `worker/index.js`, counted in D1's
`jev_sessions` table, since the rate limit binding counts each Cloudflare location separately). The
page keeps under the per-second limit itself (`src/projects/shared/scoring.js`): it sends at most one
drawing every 220 ms, and a drawing still waiting when the next stroke goes down is skipped, so every
score is for the latest drawing. Once a session reaches 10,000, the page stops sending and says so.

Setting it up takes a Turnstile widget (Cloudflare dashboard → Turnstile, managed mode) with
produceintelligence.co.nz, www.produceintelligence.co.nz, dev.produceintelligence.co.nz and localhost
as its hostnames. Then:

- its site key goes in `public-keys.json` as `turnstileSiteKey`. It's public by design (it ends up in
  the page), so it's committed. `npm run build` refuses to run without it.
- its secret key goes in each environment: `npx wrangler secret put TURNSTILE_SECRET_KEY` (and again with `--env dev`).

Locally, Cloudflare's test keys always pass: the page uses the test site key `1x00000000000000000000AA`
whenever it's served from localhost, to go with the test secret key `1x0000000000000000000000000000000AA`
in `.dev.vars`.

## Draw The Thing results database

Daily results live in Cloudflare D1, bound as `DB` (one database per environment, see `wrangler.jsonc`).
To try the worker locally with a local database, put its secrets in `.dev.vars` (gitignored):

```
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
TYPESAFE_API_KEY=<key>
```

then:

```
npx wrangler d1 migrations apply DB --local
npm run dev:worker
```

After adding a migration, apply it remotely before deploying: `npx wrangler d1 migrations apply DB --remote --env dev`
(and `--env=""` for production).

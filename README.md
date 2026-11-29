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
    shared/                      drawing canvas, cursors, score graph and API helper they share
    DrawTheThing/
    RateThatHog/
worker/                          Cloudflare Worker: /api/* for the Just For Fun projects, static assets otherwise
  daily-words.json               Draw The Thing's daily words, in order from FIRST_DAY in index.js (edit by hand)
migrations/                      D1 tables (Draw The Thing's daily attempts, results and shared drawings)
vite-plugins/                    build-time PDF thumbnails for /Slides
scripts/word-list/               builds worker/words.json (Draw The Thing's bonus words)
```

## Scripts

- `npm run dev` – local dev server (the `/api/*` routes need the Worker, so the games can't score drawings here)
- `npm run build` / `npm run lint`
- `npm run deploy:dev` – deploy to dev.produceintelligence.co.nz
- `npm run deploy` – deploy to produceintelligence.co.nz

## Draw The Thing results database

Daily results live in Cloudflare D1, bound as `DB` (one database per environment, see `wrangler.jsonc`).
To try the worker locally with a local database:

```
npx wrangler d1 migrations apply DB --local
npm run build && npx wrangler dev --local --var TYPESAFE_API_KEY:<key>
```

After adding a migration, apply it remotely before deploying: `npx wrangler d1 migrations apply DB --remote --env dev`
(and `--env=""` for production).

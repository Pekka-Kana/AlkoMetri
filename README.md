# AlkoMetri

A bare-bones, offline-capable Progressive Web App (PWA) that gets your current location and shows the live distance to the nearest Alko store in Finland.

## Features

- **Bare-bones display** — just the live distance in meters (`m`), a live countdown timer until the nearest Alko closes (or opens), a semicircle bottle-pin heading compass, and the store name.
- **Installable in Chrome** — includes a full web app manifest, maskable icons, and an offline service worker (`sw.js`).
- **Instant & offline-ready** — bundles all 359 official Alko store locations and opening hours (including holiday exceptions) in [`data/stores.json`](data/stores.json), with an automatic OpenStreetMap Overpass API fallback if needed.
- **Finnish & English** — auto-detects browser language with a quick `FI` / `EN` toggle.
- **Auto-updating store list** — weekly GitHub Actions workflow refreshes [`data/stores.json`](data/stores.json) via [`scripts/sync-stores.mjs`](scripts/sync-stores.mjs).

## Local Development

```bash
npm run dev
```

Open `http://localhost:8080` in Chrome (geolocation and PWA installability work on `localhost` and HTTPS).

## Scripts

- `npm test` — run unit tests for distance calculation, formatting, and dataset validation.
- `npm run sync:stores` — refresh `data/stores.json` from Alko's store API (with Overpass fallback).

## Hosting on GitHub Pages

Enable **Settings → Pages → Source: GitHub Actions**. The included `.github/workflows/deploy-pages.yml` workflow publishes the static PWA automatically on push to `main`.

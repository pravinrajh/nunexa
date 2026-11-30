# Nunexa

**Extract structured data from invoices, KYC, and business documents.**  
India-first · B2C freemium · B2B API

| | |
|---|---|
| GitHub | https://github.com/pravinrajh/nunexa |
| **One free deploy** | [DEPLOY.md](./DEPLOY.md) — **Netlify only** (+ Neon DB) |
| Build plan | [BUILD-PLAN.md](./BUILD-PLAN.md) |
| Specs | [product-spec/](./product-spec/) |

## Architecture (Netlify-friendly)

```
apps/web          ← ONLY thing Netlify deploys
  src/frontend/   ← UI
  src/backend/    ← DB + auth logic (stores in Neon)
  src/app/api/    ← backend HTTP (serverless on Netlify)

apps/worker       ← local OCR later — NOT on Netlify
```

Frontend builds with the app; backend APIs run in the same Netlify site.  
You do **not** need a second backend deploy.

## Local quick start

```bash
# DB: Homebrew Postgres or Neon URL in .env
cd apps/web && npm install && npm run dev
# → http://localhost:3000  (UI + /api together)
```

## Deploy

See **[DEPLOY.md](./DEPLOY.md)** — one Netlify site from this GitHub repo.

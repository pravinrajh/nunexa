# Nunexa

**Extract structured data from invoices, KYC, and business documents.**  
India-first · B2C freemium · B2B API

| | |
|---|---|
| GitHub | https://github.com/pravinrajh/nunexa |
| Specs | [`product-spec/`](./product-spec/) |
| Build plan | [`BUILD-PLAN.md`](./BUILD-PLAN.md) |
| Free deploy | [`DEPLOY.md`](./DEPLOY.md) — **Netlify Free** + **Neon Free** Postgres |

## Stack

- **Web:** Next.js (`apps/web`) — UI + control API  
- **Worker:** Python (`apps/worker`) — classify → OCR/parse → extract  
- **DB:** PostgreSQL (Docker Compose locally)  
- **OCR path:** LiteParse concepts + PaddleOCR (not OCRia-nano in prod v1)

## Quick start (local)

**DB note:** This Mac uses Homebrew `postgresql@16` (Docker not required).  
`docker compose up -d` is optional when Docker Desktop is installed.

```bash
# 1. Env
cp .env.example .env
# Set DATABASE_URL to your local user, e.g.
# postgresql://YOUR_USER@localhost:5432/nunexa?schema=public
# createdb nunexa   # once

# 2. Schema
cd nunexa
npm install
npx prisma db push
npx prisma generate

# 3. Web
cd apps/web
npm install
npm run dev
# → http://localhost:3000

# 4. Worker (separate terminal)
cd apps/worker
# Use 3.12 (system python3 may be 3.14 — too new for pydantic wheels)
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
# → http://localhost:8000/health
```

### Dev login (after signup in UI)

Create any account via **Sign up** on http://localhost:3000.  
Example used in P0 tests: `admin@nunexa.local` / `nunexa123` (local only).

## Phases

Follow **[BUILD-PLAN.md](./BUILD-PLAN.md)** — P0 foundation first, then classify (P1). Do not skip P1.

## Brand

**Nunexa** — temporary lock for development. Confirm domain (`nunexa.in` / `.com`) when you buy hosting.

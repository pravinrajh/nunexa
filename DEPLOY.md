# One deploy only — Netlify Free

Nunexa is set up so you deploy **one site** on Netlify.

```
┌─────────────────────────────────────────┐
│  ONE Netlify site (apps/web)            │
│                                         │
│  Frontend  → pages / UI (React)         │
│  Backend   → /api/* (serverless)        │
│              stores data via Prisma     │
└──────────────────┬──────────────────────┘
                   │
                   ▼
            Neon Free Postgres
            (database only — not a second “app deploy”)
```

Python `apps/worker` is **not** part of Netlify. OCR later = local or another host.

---

## Folder meaning

| Path | Role on Netlify |
|---|---|
| `apps/web/src/frontend/` | UI components |
| `apps/web/src/app/page.tsx` | Frontend screens |
| `apps/web/src/backend/` | Backend logic (DB, auth) |
| `apps/web/src/app/api/` | Backend HTTP API |
| `apps/worker/` | Local only — skip for Netlify |

---

## Steps (once)

### 1. Free database — Neon

1. https://neon.tech → create project  
2. Copy connection string  
3. On your Mac:

```bash
cd nunexa
export DATABASE_URL="postgresql://...@...neon.tech/neondb?sslmode=require"
npx prisma db push
```

### 2. One Netlify site

1. https://app.netlify.com → **Add new site → Import an existing project**  
2. GitHub → **`pravinrajh/nunexa`**  
3. Leave build settings from `netlify.toml` (base `apps/web`)  
4. **Environment variables:**

| Key | Value |
|---|---|
| `DATABASE_URL` | Neon URL |
| `NEXTAUTH_SECRET` | output of `openssl rand -base64 32` |
| `NEXTAUTH_URL` | `https://YOUR-SITE.netlify.app` (set after first URL is known) |

5. Deploy → open URL → Sign up  

That is the **only** app deploy. No separate backend server to host.

---

## Local (same shape)

```bash
# terminal 1 — one process = frontend + backend API
cd nunexa/apps/web && npm run dev
```

Worker optional (P1+ only): see `apps/worker/README.md`.

---

## GitHub

https://github.com/pravinrajh/nunexa  
Push to `main` → Netlify auto-redeploys (if linked).

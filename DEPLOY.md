# Deploy Nunexa (GitHub + Netlify Free)

## What runs where

| Piece | Free host |
|---|---|
| Code | **GitHub** `pravinrajh/nunexa` |
| Web (Next.js + auth) | **Netlify Free** |
| Postgres | **Neon Free** (Netlify has no database) |
| Python OCR worker | **Not on Netlify** — keep local for P1+, or use Render/Railway later |

Netlify Free is fine for the P0 site (signup/login/shells). Heavy OCR cannot run as a Netlify Function (timeouts / no long Python process).

---

## 1. GitHub (done when you push)

Repo: https://github.com/pravinrajh/nunexa

---

## 2. Free Postgres (Neon) — required before Netlify works with auth

1. Sign up: https://neon.tech (free)
2. Create project → copy connection string  
   Example: `postgresql://user:pass@ep-xxx.aws.neon.tech/neondb?sslmode=require`
3. From your machine (once):

```bash
cd nunexa
export DATABASE_URL="paste-neon-url-here"
npx prisma db push
```

---

## 3. Netlify Free

1. Sign up: https://app.netlify.com (no card needed on Free plan)
2. **Add new site → Import from Git → GitHub → `pravinrajh/nunexa`**
3. Netlify should read `netlify.toml` (`base = apps/web`)
4. **Site settings → Environment variables** add:

| Key | Value |
|---|---|
| `DATABASE_URL` | Neon URL (same as above) |
| `NEXTAUTH_SECRET` | `openssl rand -base64 32` output |
| `NEXTAUTH_URL` | Your Netlify URL, e.g. `https://something.netlify.app` |

5. Deploy. After first deploy, if URL differs, update `NEXTAUTH_URL` and redeploy.

6. Open the site → Sign up a test user.

---

## 4. Limits to expect

- Netlify Free: bandwidth / build minutes / function caps (site pauses if exceeded until next month or upgrade)
- Cold starts on serverless
- Worker OCR (P1+) still runs on your Mac until you add Render/Railway free tier for `apps/worker`

---

## Why not “only Netlify”?

Nunexa needs a real Postgres and (later) a long-running Python worker. Netlify hosts the **frontend + API routes**. Neon fills the DB gap for free.

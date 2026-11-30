# Deploy = ONE Netlify site = ONE URL

You open **only** something like:

`https://nunexa-xxxx.netlify.app`

That is the only website. Frontend + backend API are both inside that one site.

---

## Why Neon was mentioned (not a second deploy)

| | Netlify | Neon |
|---|---|---|
| What it is | Your **app** (pages + `/api`) | **Database** only (stores users) |
| Do you get a second public URL? | **Yes — this is your site** | **No** — you never open Neon as a website |
| Do you “deploy” the app there? | **Yes — once** | No — only paste a connection string |

Think: Netlify = restaurant (one address). Neon = fridge in the kitchen (customers never go there).

Without any database, **Sign up / Sign in cannot save accounts**. Netlify Free does not include Postgres, so the fridge has to be Neon (free) or similar.

---

## What you do (still one app URL)

1. Create **one** Netlify site from GitHub `pravinrajh/nunexa`
2. Create a free Neon project → copy `DATABASE_URL` (settings only, not a second site)
3. In Netlify → Environment variables:

| Key | Value |
|---|---|
| `DATABASE_URL` | Neon connection string |
| `NEXTAUTH_SECRET` | `openssl rand -base64 32` |
| `NEXTAUTH_URL` | your **single** Netlify URL |

4. Deploy once → use that **one** URL

---

## Not deployed on Netlify

- `apps/worker` (Python OCR) — local later. Not a second public URL either.

---

Repo: https://github.com/pravinrajh/nunexa

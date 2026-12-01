# Deploy — GitHub Pages (github.io)

**Live URL (after Pages enable):**  
https://pravinrajh.github.io/nunexa/

One public URL. Static site from the `site/` folder. Deployed by GitHub Actions on every push to `main`.

## What github.io can and cannot do

| Works on github.io | Does not work on github.io |
|---|---|
| Brand / landing / product overview | Next.js `/api` backend |
| Links to GitHub source | Prisma / Postgres / signup persistence |
| Free, one URL | Python OCR worker |

Full extract app (auth + DB + OCR) still runs **local** from `apps/web` until you add a Node host. github.io is the public face now.

**After P6:** follow [`docs/HOST-CHECKLIST.md`](./docs/HOST-CHECKLIST.md) before buying domain / Postgres / object storage.

## Enable Pages (once)

If the site 404s after the first Actions run:

1. Repo → **Settings → Pages**
2. Source: **GitHub Actions**

Or via CLI (already attempted in setup):

```bash
gh api repos/pravinrajh/nunexa/pages -X POST -f build_type=workflow
```

## Local preview

Open `site/index.html` in a browser, or:

```bash
cd site && python3 -m http.server 8080
# http://localhost:8080
```

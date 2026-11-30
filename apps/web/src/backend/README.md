# Backend (runs on Netlify as serverless API)

This folder is the **server-side** of Nunexa:

- `db.ts` — Prisma → Neon Postgres (data storage)
- `auth.ts` — NextAuth config

**Entry points** (HTTP): `src/app/api/**`  
On Netlify, those routes become serverless functions automatically via `@netlify/plugin-nextjs`.

You do **not** deploy a second backend service. One Netlify site = frontend pages + these APIs.

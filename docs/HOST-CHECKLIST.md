# Host buy checklist (after P6)

Do **not** buy hosting until local P0–P6 acceptance passes. Then:

## 1. Domain
- [ ] Check `nunexa.in` / `nunexa.com` availability
- [ ] Buy domain + point DNS (A/CNAME) to host

## 2. Managed Postgres
- [ ] Neon / Railway / RDS Postgres
- [ ] Set `DATABASE_URL` (pooled + direct if needed)
- [ ] `npx prisma db push` (or migrate)

## 3. Object storage
- [ ] R2 / S3 bucket for uploads
- [ ] Switch `STORAGE_PROVIDER` from `local`
- [ ] Lifecycle: delete originals after extract (already app-side)

## 4. Secrets
- [ ] Strong `NEXTAUTH_SECRET`
- [ ] `NEXTAUTH_URL=https://…`
- [ ] `GEMINI_API_KEY` (and fallbacks)
- [ ] Razorpay **live** keys + webhook secret
- [ ] `INTERNAL_JOB_EVENT_SECRET`

## 5. Processes
- [ ] `apps/web` on Node host (Fly / Railway / VPS / Render)
- [ ] Separate `apps/worker` process (same image or service)
- [ ] Cron every 15–30m: `scripts/ops_cron.sh` (stuck + retention)

## 6. HTTPS + hardening
- [ ] TLS terminated at edge
- [ ] Confirm API keys hashed, webhooks HMAC-verified
- [ ] Rate limits on `/api/v1`
- [ ] No secrets in git / client bundles

## Soft launch
- [ ] India-only invite / waitlist
- [ ] Measure real COGS vs `UsageLedger.costInrEstimate`
- [ ] Adjust Starter/Pro prices

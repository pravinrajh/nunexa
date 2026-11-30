# Reuse from Gnosis — What to Take vs Rebuild

This repo (`Gnosis`) is a useful **seed**, not the product brand. Old docs under `/docs/BRD.md` and `/docs/CURRENT-STAGE.md` describe an earlier MVP and are **stale relative to `product-spec/`**.

---

## Take (adapt / copy)

| Gnosis area | Why useful | Adapt for new product |
|---|---|---|
| Prisma org / user / member / apiKey / webhook / audit / job / template | Multi-tenant shape already matches BRD | Add GuestSession, Plan*, DocumentMemory, classification fields |
| NextAuth credentials + org on session | Works for B2B admin + B2C auth | Rebrand pages; harden seed password for prod |
| `/api/v1/extractions` 202 + poll pattern | Correct async API shape | Point processing to Python worker |
| Template editor + field types | B2B builder head start | Add publish immutability + rules UI |
| Export JSON/CSV/XLSX | B2C/B2B downloads | Add DOCX; selected-fields only |
| Validation module | Schema checks | Keep; feed confidence |
| Regex extraction design (`docs/REGEX-EXTRACTION-DESIGN.md`) | T3 rules concept | Implement in worker + Memory |
| Rate limit + audit helpers | Ops basics | Keep |
| shadcn UI + dashboard charts | Speed | New B2C field-picker UX |
| Dockerfile Tesseract idea | OCR in container | Prefer Python worker image with Paddle |

---

## Do not take as-is

| Gnosis area | Why |
|---|---|
| Z.ai-only LLM path as primary | Cost/control; use Flash-Lite + fallbacks |
| In-memory queue as final design | OK for P0; replace with DB poll / Redis |
| `/tmp` local storage as production | Use R2/S3 + delete-after-extract |
| Branding “Gnosis” / default `admin@gnosis.local` in prod | New brand; secure seed |
| OCRia-nano without license review | Legal risk for competing SaaS |
| PackCAM / `worklog.md` content | Unrelated |

---

## Rebuild (new)

1. **Stage 0 classifier** + PageProfiles (LiteParse-style)  
2. **Python Pass-A worker** (LiteParse + Paddle)  
3. **B2C** guest/7-free + preview + field checklist + camera  
4. **Document Memory** + rules-first path  
5. **Razorpay** metering  
6. **Retention cron** + original delete pipeline  

---

## Suggested copy order when starting P0

1. Prisma models (extend, don’t delete job/template)  
2. Auth + org scoping middleware  
3. Job create/poll routes (stub worker)  
4. Template CRUD  
5. Export helpers  
6. Then stop copying — implement P1 worker fresh in Python  

---

## Mental model

```
Gnosis = spare parts warehouse
product-spec/ = blueprint
new app = vehicle you assemble
```

# Nunexa on Google Cloud (viyan-p2p)

Live extract needs **web + worker + Postgres + object storage**. GitHub Pages / Netlify UI alone cannot OCR.

| Piece | GCP service |
|---|---|
| Control plane | Cloud Run `nunexa-web` |
| OCR / extract worker | Cloud Run `nunexa-worker` (`min-instances=1` so the poll loop stays up) |
| Database | Cloud SQL Postgres `nunexa-pg` |
| Uploads | GCS bucket via S3-compatible HMAC (`STORAGE_PROVIDER=s3`) |
| Secrets | Secret Manager |

Region: `asia-south1`. Account: `pravin.viyan@gmail.com`.

OCR plan is unchanged: Tesseract in the worker, Gemini only at Stage 3 if `GEMINI_API_KEY` is set. See [OCR-RUNBOOK.md](./OCR-RUNBOOK.md).

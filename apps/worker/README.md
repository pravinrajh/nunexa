# Worker — LOCAL ONLY (not Netlify)

Python OCR / classify worker for P1+.

**Do not deploy this to Netlify.** Netlify Free = one site (`apps/web` only).

Run locally when you start P1:

```bash
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

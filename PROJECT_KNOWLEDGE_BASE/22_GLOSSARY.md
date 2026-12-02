# 22 — Glossary

| Term | Meaning in Nunexa Context | Source Reference |
|---|---|---|
| **Pass-A / T1** | Local CPU first-pass parser (PyMuPDF + Tesseract OCR; spec aims for LiteParse + PaddleOCR) | `BRD.md:130-165`, `pipeline.py` |
| **Pass-B / T2** | Escalation tier for handwriting or degraded pages; currently sets `max_confidence_cap = 0.65` | `ARCHITECTURE.md:110`, `main.py:203` |
| **T0** | Digital native PDF page path (`len(text) >= 50`, `needs_ocr=false`, zero OCR cost) | `pipeline.py:117-130` |
| **T3** | Zero-AI deterministic regex rules path powered by `Template` starter rules or `DocumentMemory` | `rules_engine.py`, `extract.py:51-96` |
| **Document Memory** | Persistent store mapping a 32-char label-structure `fingerprint` to learned extraction regex rules | `schema.prisma:191`, `memory.py` |
| **Fingerprint** | SHA-256 prefix hash of up to 24 extracted label keys (left of `:`) representing document layout | `fingerprint.py:8-39` |
| **Studio** | B2C interactive extraction tab (`ExtractPanel view="studio"`) | `page.tsx:83`, `extract-panel.tsx` |
| **Documents / Shelf** | Authenticated B2C history view (`ExtractPanel view="library"`) showing retained structured outputs | `page.tsx:90`, `extract-panel.tsx:221` |
| **Business Desk** | Authenticated B2B workspace combining `TemplatesPanel` ("Schemas") and `SettingsPanel` ("Access/Billing/Usage") | `page.tsx:141-177` |
| **Schema / Template** | Customer-defined typed field list + instructions + rules (`Template` table); published versions lock `PATCH` | `templates.ts`, `templates/[id]/route.ts` |
| **GST / GSTIN** | India Goods & Services Tax / 15-character Taxpayer Identification Number (`[0-9A-Z]{15}`) | `templates.ts:52`, `gst_invoice_01.txt` |
| **CGST / SGST / IGST** | Central, State, and Integrated GST tax components on Indian tax invoices | `templates.ts:22-24` |
| **PAN / Aadhaar** | Indian KYC documents: Permanent Account Number (`[A-Z]{5}\d{4}[A-Z]`) and 12-digit Unique ID | `detect_fields.py:16,27`, `kyc_pan_01.txt` |
| **Billable Pages** | Page count adjusted by `cameraPageMultiplier` (`1.5×`, rounded up) for camera captures | `pipeline.py:88-91`, `PlanLimit` |
| **Guest Pool** | Single shared `Organization` row auto-created to hold unauthenticated guest `Job` rows | `jobs/route.ts:62-66` |
| **Control Plane / Processing Plane** | Architectural split: Next.js (`apps/web`) handles auth/APIs/billing; Python (`apps/worker`) handles OCR/AI | `ARCHITECTURE.md:121-131` |
| **Gnosis** | Predecessor codebase referenced in `product-spec/brd/REUSE-FROM-GNOSIS.md` (not present in this repo) | `REUSE-FROM-GNOSIS.md` |

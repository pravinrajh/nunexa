# Sample documents (India golden set)

Synthetic, redacted fixtures for local metrics — **no real PII**.

| File | Purpose |
|---|---|
| `manifest.json` | Case index |
| `gst_invoice_01.txt` + `.expected.json` | GST header F1 |
| `po_01.txt` + `.expected.json` | Purchase order |
| `kyc_pan_01.txt` + `.expected.json` | PAN KYC |
| `sample_gst_invoice.txt` | P3 rules smoke |

```bash
# From nunexa/
apps/worker/.venv/bin/python scripts/golden_metrics.py
```

BRD §12 targets: GST header F1 ≥ 0.90 · doc-type accuracy ≥ 0.85 · line-item F1 tracked as gap until table parser.

Add permissioned real PDFs later (never commit customer PII without consent).

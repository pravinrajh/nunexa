# Product Spec — Nunexa

**Brand (locked for now):** **Nunexa**  
**App folder:** [`../nunexa/`](../nunexa/)  
**Status:** Spec frozen — execute via `nunexa/BUILD-PLAN.md`  
**Relation to Gnosis:** Concepts reused; product brand is Nunexa. Old `docs/BRD.md` is not source of truth.

This folder is the **requirements** source of truth. Implementation lives in **`nunexa/`**.

## Contents

| Path | Purpose |
|---|---|
| [`brd/BRD.md`](./brd/BRD.md) | Full Business Requirements Document (v2) |
| [`brd/EXECUTION-PLAN.md`](./brd/EXECUTION-PLAN.md) | Phase map P0–P6 |
| [`brd/ARCHITECTURE.md`](./brd/ARCHITECTURE.md) | System design, OCRia-style routing |
| [`brd/DATA-MODEL.md`](./brd/DATA-MODEL.md) | Database entities |
| [`brd/API-OUTLINE.md`](./brd/API-OUTLINE.md) | Public API + webhooks |
| [`brd/REUSE-FROM-GNOSIS.md`](./brd/REUSE-FROM-GNOSIS.md) | What to copy from Gnosis |
| [`brd/AI-EXTRACTION-LOCKED.md`](./brd/AI-EXTRACTION-LOCKED.md) | **Frozen** Stage 3 AI / fallback rules |
| [`../nunexa/BUILD-PLAN.md`](../nunexa/BUILD-PLAN.md) | **Nunexa build plan (start here to code)** |

## Decisions

| Topic | Status |
|---|---|
| Brand | ✅ Nunexa |
| App location | ✅ `nunexa/` new folder |
| Host | ⏳ Buy later — develop locally first |
| OCRia-nano in prod v1 | ❌ No (license) — Paddle/LiteParse path |

## How to execute

1. Read BRD once.
2. Follow [`nunexa/BUILD-PLAN.md`](../nunexa/BUILD-PLAN.md) day-by-day / phase-by-phase.
3. Do not skip **P1 (Classify)**.

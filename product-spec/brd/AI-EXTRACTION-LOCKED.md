# Stage 3 AI extraction — FROZEN

**Status:** Locked — do not redesign without an explicit decision-log change.  
**Date:** 2026-11-30  

The model **only fills fields**. Tokens stay outside the code, **one provider at a time**, with a **fallback chain** when a token dies or the answer is bad.

---

## Pipeline boundary

The pipeline stays the same **up to the text**:

| Stage | May call AI? |
|---|---|
| 0 Classify | **No** |
| 1 Native PDF text | **No** |
| 1 OCR | **No** |
| 2 Detect / Memory / rules match | **No** (rules path skips AI entirely) |
| **3 Structure (field fill)** | **Yes — only here** |

Stage 3 sends exactly three things:

1. Page / document **text**  
2. **Field list** (schema)  
3. Short **instruction**  

It expects **JSON** back.

The model does **not**:

- store the file  
- run OCR  
- talk to the browser  

---

## Locked choices

| Piece | Locked choice |
|---|---|
| First token / provider | **Gemini Flash-Lite** |
| Where the key lives | Its own secret (`GEMINI_API_KEY` now; Secret Manager on GCP later). **Not** in the repo. **Not** in the frontend. |
| Adding another AI | A **second secret** + a small adapter with the same `extract(text, fields)` shape. OpenAI or anything else plugs in the same way. |
| What the job stores | Which **provider** and **model** actually ran, **token counts**, and whether a **fallback** was used. The **key itself is never** stored on the job. |
| When to switch | Expired/invalid key, quota, timeout, empty JSON, or failed validation → try the **next** provider in the list. |
| Fallback shape | An **ordered list**, one call after another. Example later: Gemini Flash-Lite → second Gemini model → other vendor. **Never** call all providers together. |
| Rules path | A known document that rules already cover **never** calls an AI. |

---

## Process boundary

The **worker** is the **only** process that:

- reads provider secrets  
- calls the AI API  

If a Gemini key expires, replace **that one secret**. Upload flow and other keys stay as they are. A provider that keeps returning bad fields can be moved down the list or turned off **without** a new pipeline.

---

## Adapter contract (required shape)

```ts
type FieldDef = { name: string; type?: string; required?: boolean; description?: string }

type ExtractResult = {
  data: Record<string, unknown>
  provider: string
  model: string
  tokensIn?: number
  tokensOut?: number
}

interface FieldExtractor {
  readonly provider: string
  extract(text: string, fields: FieldDef[], instruction?: string): Promise<ExtractResult>
}
```

Orchestrator: try `providers[0]`, on switch conditions try `providers[1]`, …  
Persist on job: `llmModelUsed`, `usedFallback`, token counts — never the API key.

---

## Env (worker / server only)

```bash
GEMINI_API_KEY=          # primary
# OPENAI_API_KEY=        # when adapter added
EXTRACTOR_FALLBACK_CHAIN=gemini-flash-lite,openai-gpt-4o-mini
```

Frontend and public Netlify browser bundle must never receive these values.

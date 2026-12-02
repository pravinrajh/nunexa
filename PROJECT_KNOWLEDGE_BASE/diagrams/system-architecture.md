# System Architecture Diagram

> **Confidence:** High — Reflects actual deployed/runtime component topology in `apps/web`, `apps/worker`, `prisma/schema.prisma`, `site/`, and `.github/workflows/pages.yml`.

```mermaid
flowchart TB
    subgraph Clients["External Clients & Systems"]
        B2C["B2C Browser / Mobile Camera"]
        B2B["B2B ERP / Integrator (Bearer nx_live_...)"]
        HookTarget["Customer Webhook Receiver"]
        RZP["Razorpay Orders & Webhooks"]
        PagesUser["Public Visitor (github.io)"]
    end

    subgraph StaticSite["GitHub Pages (.github/workflows/pages.yml)"]
        GH["site/index.html + site/styles.css"]
    end

    subgraph WebPlane["Control Plane: apps/web (Next.js 15, port 3000)"]
        UI["Frontend SPA (page.tsx, ExtractPanel, TemplatesPanel, SettingsPanel)"]
        Auth["NextAuth JWT + requireApiAuth + RateLimit Map"]
        WebAPI["App Router APIs (/api/jobs, /api/templates, /api/billing, /api/v1/*, /api/internal/*)"]
        Storage["storage.ts + file-sniff.ts"]
    end

    subgraph SharedInfra["Shared Local / Data Plane"]
        FS[("Local Upload Dir\n./.tmp/uploads/{jobId}")]
        PG[("PostgreSQL 16\n14 Prisma Tables")]
    end

    subgraph WorkerPlane["Processing Plane: apps/worker (FastAPI, port 8000)"]
        WorkerHTTP["FastAPI /health & /jobs/{id}/process\n+ 2s Poll Loop (SKIP LOCKED)"]
        Stage01["Stage 0/1: pipeline.py\nPyMuPDF + image_preprocess.py + Tesseract"]
        Stage2["Stage 2: detect_fields.py\n+ fingerprint.py + memory.py"]
        Stage3["Stage 3: extract.py\nT3 rules_engine.py → FallbackChain"]
        Gemini["Google Gemini 2.5 Flash-Lite API"]
    end

    PagesUser --> GH
    B2C --> UI
    UI --> Auth --> WebAPI
    B2B --> Auth
    WebAPI --> PG
    WebAPI --> Storage --> FS
    WebAPI -. "POST /jobs/{id}/process (best-effort)" .-> WorkerHTTP
    WebAPI <--> RZP

    WorkerHTTP <--> PG
    Stage01 --> FS
    WorkerHTTP --> Stage01 --> Stage2 --> Stage3
    Stage3 --> Gemini
    Stage3 -. "unlink original after done" .-> FS
    WorkerHTTP -- "POST /api/internal/job-events\n(X-Internal-Secret)" --> WebAPI
    WebAPI -- "HMAC-SHA256 POST (single try)" --> HookTarget
```

> **Topology Warning [Verified]:** `FS` (`./.tmp/uploads`) requires `apps/web` and `apps/worker` to share a filesystem. Deploying `apps/web` to Netlify (`netlify.toml`) while hosting `apps/worker` elsewhere breaks upload handoff until R2/S3 object storage replaces local disk.

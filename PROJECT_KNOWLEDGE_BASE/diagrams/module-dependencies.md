# Module Dependencies Diagram

> **Confidence:** High — Mapped directly from `import` statements across `apps/web/src/**` and `apps/worker/app/**`.

```mermaid
flowchart LR
    subgraph Frontend["apps/web/src/frontend & app/page.tsx"]
        Page["app/page.tsx"]
        AuthProv["auth-provider.tsx"]
        ExtractUI["extract-panel.tsx"]
        TplUI["templates-panel.tsx"]
        SetUI["settings-panel.tsx"]
    end

    subgraph Routes["apps/web/src/app/api/**"]
        RAuth["api/auth/{signup,[...nextauth]}"]
        RJobs["api/jobs/{.,[id],[id]/confirm,[id]/export}"]
        RTpl["api/templates/{.,[id],[id]/publish}"]
        RBil["api/billing/{plans,status,checkout,confirm,razorpay/webhook}"]
        RV1["api/v1/{extractions,templates,api-keys,webhooks,usage}"]
        RInt["api/internal/{job-events,ops}"]
    end

    subgraph Backend["apps/web/src/backend/**"]
        BAuth["auth.ts / session.ts"]
        BApiAuth["api-auth.ts"]
        BKeys["api-keys.ts"]
        BRL["rate-limit.ts"]
        BStore["storage.ts"]
        BSniff["file-sniff.ts"]
        BQuota["quota.ts"]
        BPlans["plans.ts"]
        BBil["billing.ts"]
        BTpl["templates.ts"]
        BJobs["jobs-public.ts"]
        BExp["export.ts"]
        BHook["webhooks.ts"]
        BUse["usage.ts"]
        BOps["ops.ts"]
        BDB["db.ts (Prisma)"]
    end

    subgraph Worker["apps/worker/app/**"]
        WMain["main.py"]
        WDB["db.py (psycopg)"]
        WPipe["pipeline.py"]
        WImg["image_preprocess.py"]
        WDet["detect_fields.py"]
        WExt["extract.py"]
        WFP["fingerprint.py"]
        WMem["memory.py"]
        WRule["rules_engine.py"]
        WChain["extractors/{chain,types,gemini_flash_lite,heuristic}.py"]
        WNot["notify.py"]
    end

    Page --> ExtractUI & TplUI & SetUI
    ExtractUI --> RJobs & RTpl
    TplUI --> RTpl
    SetUI --> RV1 & RBil
    Page --> RAuth

    RAuth --> BAuth & BDB
    RJobs --> BAuth & BStore & BQuota & BExp & BDB
    RTpl --> BAuth & BTpl & BDB
    RBil --> BAuth & BBil & BPlans & BQuota & BDB
    RV1 --> BApiAuth & BKeys & BStore & BQuota & BTpl & BJobs & BExp & BUse & BHook & BDB
    RInt --> BUse & BHook & BOps & BDB

    BApiAuth --> BKeys & BRL & BAuth & BDB
    BStore --> BSniff
    BQuota --> BBil & BPlans & BDB
    BPlans --> BDB
    BBil --> BPlans & BDB
    BUse --> BBil & BDB
    BHook --> BDB
    BOps --> BDB

    WMain --> WDB & WPipe & WDet & WExt & WNot
    WPipe --> WImg
    WExt --> WChain & WFP & WMem & WRule
    WMem --> WDB
    WNot -. "HTTP POST" .-> RInt
    RJobs -. "HTTP POST" .-> WMain
    RV1 -. "HTTP POST" .-> WMain
```

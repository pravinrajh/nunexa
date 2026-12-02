# AI Working Guidelines & Knowledge Maintenance Protocol

> **Mandatory Reading:** Every AI coding agent and human engineer working on `nunexa` MUST follow these rules before modifying code, schema, or documentation.

---

## 1. Core Operating Principles

1. **Read `00_START_HERE.md` first** before planning or making significant changes.
2. **Read the relevant module documentation** ([`08_MODULE_DOCUMENTATION.md`](./08_MODULE_DOCUMENTATION.md), [`09_API_DOCUMENTATION.md`](./09_API_DOCUMENTATION.md), [`05_DATABASE_ARCHITECTURE.md`](./05_DATABASE_ARCHITECTURE.md)) before modifying any file in that domain.
3. **Follow existing architectural boundaries & conventions**:
   - Control plane (`apps/web`): Next.js UI + Auth + Billing + API/Quota/Webhook orchestration. Never run heavy OCR or call external LLM provider APIs directly from Next.js.
   - Processing plane (`apps/worker`): Classify, OCR/parse, detect fields, Document Memory lookup, rules engine (T3), and Stage 3 LLM extraction (`extract.py`).
   - Respect [`product-spec/brd/AI-EXTRACTION-LOCKED.md`](../product-spec/brd/AI-EXTRACTION-LOCKED.md): Stages 0–2 MUST NOT invoke LLMs; Stage 3 uses the ordered `FallbackChain` interface with secrets kept strictly out of database rows and client code.
4. **Never assume business rules**: Verify quota rules (`quota.ts`), retention rules (`ops.ts`), and template immutability (`templates/[id]/route.ts`) in code and `product-spec/brd/BRD.md`. If a rule conflicts between spec and code, verify intent with the user before changing behavior.
5. **Never bypass authorization or validation**:
   - All authenticated endpoints must call `requireSession()` or `requireApiAuth(req, scope)` and filter DB queries explicitly by `organizationId`.
   - Never fall back to `{ where: { id } }` without verifying org or verified guest ownership.
   - All uploaded files must pass magic-byte sniffing (`file-sniff.ts`) and size/page caps before writing or processing.
6. **Preserve existing working functionality**: Verify smoke workflows (`scripts/golden_metrics.py`, `scripts/smoke_p3_rules.py`..`smoke_p6_ops.py`) and UI flows (`Studio`, `Documents`, `Business`, plus static mirror `site/` when UI copy/layout changes intentionally).
7. **Analyze database change impacts**:
   - Remember that `prisma/schema.prisma` generates its client into `apps/web/node_modules/.prisma/client`, AND `apps/worker/app/db.py` / `memory.py` / `main.py` execute **raw SQL** against double-quoted Prisma table and column names (`"Job"`, `"Template"`, `"DocumentMemory"`, `"selectedFieldsJson"`).
   - Renaming or dropping ANY model or column in `prisma/schema.prisma` requires updating raw SQL in `apps/worker/app/*.py` and `apps/web/src/backend/ops.ts` (`sweepStuckJobs`), plus writing safe non-destructive migrations.
8. **Avoid unnecessary dependencies**: Prefer standard library / existing deps (`fitz`, `Pillow`, `psycopg`, `bcryptjs`, `NextAuth`, `Prisma`). Never add GPL/commercial-restricted weights (e.g., OCRia-nano without license) to `apps/worker`.
9. **Run relevant checks after changes**:
   - Web: `npx tsc --noEmit`, `npm run lint`, `npm run build` in `apps/web`.
   - Worker: syntax parse / unit tests, `python scripts/golden_metrics.py`, `python scripts/smoke_p3_rules.py`, and end-to-end smoke scripts (`p4`, `p5`, `p6`) when DB + servers are running.
10. **Update the knowledge base**: Whenever architecture, workflows, API endpoints, DB schemas, security rules, or business logic change, update the corresponding `PROJECT_KNOWLEDGE_BASE/` files in the same task/PR.
11. **Document significant architectural decisions**: Add a dated ADR entry to [`21_ARCHITECTURAL_DECISIONS.md`](./21_ARCHITECTURAL_DECISIONS.md) explaining context, options considered, decision, and consequences.
12. **Never overwrite documentation blindly**: Read existing `PROJECT_KNOWLEDGE_BASE/` files and `product-spec/` docs before editing so verified facts, historical notes, and evidence citations are preserved.

---

## 2. Change-Type Impact Map (Where to Look & What to Update)

| If you modify… | Check these code dependencies | Update these KB docs |
|---|---|---|
| `prisma/schema.prisma` | `apps/worker/app/{db,main,memory}.py`, `apps/web/src/backend/ops.ts`, `prisma generate` | `05_DATABASE_ARCHITECTURE.md`, `diagrams/database-er-diagram.md`, `23_CHANGELOG.md` |
| `apps/web/src/app/api/**` | `api-auth.ts`, `session.ts`, `quota.ts`, `docs/API.md`, `smoke_p*.py` | `09_API_DOCUMENTATION.md`, `07_USER_ROLES_AND_PERMISSIONS.md`, `13_AUTHENTICATION_AND_SECURITY.md` |
| `apps/worker/app/**` | `pipeline.py`, `extract.py`, `rules_engine.py`, `memory.py`, `notify.py` | `04_SYSTEM_ARCHITECTURE.md`, `06_BUSINESS_LOGIC.md`, `11_BACKEND_ARCHITECTURE.md`, `diagrams/application-flow.md` |
| `apps/web/src/frontend/**` | `page.tsx`, `tailwind.config.ts`, `site/index.html` & `site/styles.css` | `10_FRONTEND_ARCHITECTURE.md`, `12_UI_UX_DESIGN_SYSTEM.md` |
| Quotas / Billing / Plans | `plans.ts`, `quota.ts`, `billing.ts`, `usage.ts`, `internal/job-events/route.ts` | `06_BUSINESS_LOGIC.md`, `08_MODULE_DOCUMENTATION.md`, `14_INTEGRATIONS.md` |
| Dependencies / Infra / Env | `.env.example`, `netlify.toml`, `docker-compose.yml`, `HOST-CHECKLIST.md` | `02_TECH_STACK.md`, `15_DEPLOYMENT_AND_INFRASTRUCTURE.md`, `17_PERFORMANCE_AND_SCALABILITY.md` |
| Any P0–P3 fix completed | Re-audit resolved issue | `18_KNOWN_ISSUES_AND_TECHNICAL_DEBT.md`, `19_IMPROVEMENT_RECOMMENDATIONS.md`, `20_PRODUCT_ROADMAP.md`, `audits/*.md`, `23_CHANGELOG.md` |

---

## 3. Lightweight Post-Change Documentation Checklist

Copy into PR descriptions or session summaries after any meaningful feature or bug fix:

```markdown
### KB Update Checklist
- [ ] Verified changes against `AI-EXTRACTION-LOCKED.md` and `AI_WORKING_GUIDELINES.md`
- [ ] Updated affected `PROJECT_KNOWLEDGE_BASE/` docs (API / DB / Modules / Architecture)
- [ ] Updated Mermaid diagrams if data model, routes, or pipeline stages changed
- [ ] Recorded new ADR in `21_ARCHITECTURAL_DECISIONS.md` (if architectural)
- [ ] Updated `18_KNOWN_ISSUES_AND_TECHNICAL_DEBT.md` / `audits/*` if an issue was fixed or introduced
- [ ] Appended summary entry to `23_CHANGELOG.md`
- [ ] Verified typecheck, lint, golden metrics, and smoke tests
```

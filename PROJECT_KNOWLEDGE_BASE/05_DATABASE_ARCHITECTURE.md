# 05 — Database Architecture

> **Confidence:** High — Verified from `prisma/schema.prisma` (267 lines), `apps/worker/app/db.py`, `apps/worker/app/memory.py`, and `apps/web/src/backend/*.ts`.

---

## 1. Engine & Schema Management

- **Database Engine:** PostgreSQL 16 (`docker-compose.yml`, `prisma/schema.prisma:9-12`).
- **ORM / Access Layer:**
  - `apps/web`: Prisma Client `6.19.3` (generated to `apps/web/node_modules/.prisma/client`), singleton in `apps/web/src/backend/db.ts`.
  - `apps/worker`: Raw SQL via `psycopg` 3.2.4 (`dict_row`), stripping `?schema=public` query params in `apps/worker/app/db.py:13-20`.
- **Migration Strategy:** Uses `prisma db push` (`BUILD-PLAN.md:70`) — **no `prisma/migrations/` folder exists** in the repo. This is risky for production data evolution.

---

## 2. Complete Table & Model Catalog (14 Models)

### Tenant & Identity Domain
1. **`Organization`** (`schema.prisma:14-29`)
   - Columns: `id` (cuid PK), `name`, `status` (default `"active"`), `retentionDays` (Int, default `90`), `createdAt`, `updatedAt`.
   - Relations: `members[]`, `templates[]`, `jobs[]`, `apiKeys[]`, `webhooks[]`, `auditLogs[]`, `subscriptions[]`.
   - *Runtime note:* A shared organization named `"Guest Pool"` is lazily auto-created by `POST /api/jobs` (`jobs/route.ts:62-66`) for all unauthenticated guest jobs.
2. **`User`** (`schema.prisma:31-45`)
   - Columns: `id` (PK), `email` (`@unique`), `name?`, `passwordHash`, `status` (`"active"`), `freeJobsUsed` (Int, default `0`), `createdAt`, `updatedAt`.
   - Relations: `memberships[]`, `jobs[]`, `auditLogs[]`.
3. **`OrganizationMember`** (`schema.prisma:47-58`)
   - Columns: `id` (PK), `organizationId` (FK -> `Organization` Cascade), `userId` (FK -> `User` Cascade), `role` (`"member"`, set to `"admin"` on signup), `createdAt`.
   - Constraints: `@@unique([organizationId, userId])`.
4. **`GuestSession`** (`schema.prisma:60-68`)
   - Columns: `id` (PK), `deviceFingerprint` (`@unique`, 32-char SHA-256 of `nunexa_guest` cookie), `usedJobs` (Int, `0`), `createdAt`, `lastSeenAt`.
   - Relations: `jobs[]`.

### Extraction & Templates Domain
5. **`Template`** (`schema.prisma:70-89`)
   - Columns: `id` (PK), `organizationId` (FK Cascade), `name`, `documentType` (`"invoice"`), `fieldsJson` (`"[]"`), `instructions?`, `isPublished` (`false`), `version` (Int, `1`), `extractionRulesJson?`, `primaryModel?`, `fallbackModelsJson?`, `createdAt`, `updatedAt`.
   - Indexes: `@@index([organizationId])`.
6. **`Job`** (`schema.prisma:91-137`)
   - Identity & Routing: `id` (PK), `organizationId?` (FK Cascade), `userId?` (FK SetNull), `guestSessionId?` (FK SetNull), `templateId?` (FK SetNull), `channel` (`"b2c"`), `mode` (`"selected_fields"`).
   - File Info: `fileName`, `fileSize` (Int), `mimeType`, `storageKey`.
   - Lifecycle & Outputs (mostly JSON strings): `status` (`"queued"`), `stage?`, `pageCount?`, `billablePages?`, `classificationJson?`, `previewMarkdown?`, `detectedFieldsJson?`, `selectedFieldsJson?`, `extractedJson?`, `validationJson?`, `confidenceJson?`, `customFieldAttemptsJson?`.
   - Telemetry & Governance: `ocrEngine?`, `llmModelUsed?`, `llmTokensIn?`, `llmTokensOut?`, `usedFallback` (`false`), `webhookOverrideUrl?`, `errorMessage?`, `errorCode?`, `originalDeletedAt?`, `retentionUntil?`, `totalProcessingMs?`, `createdAt`, `completedAt?`.
   - Indexes: `@@index([organizationId])`, `@@index([status])`, `@@index([createdAt])`.
7. **`DocumentMemory`** (`schema.prisma:191-204`)
   - Columns: `id` (PK), `organizationId?`, `templateId?`, `fingerprint`, `docType?`, `labelMapJson?`, `rulesJson?`, `successCount` (`0`), `failCount` (`0`), `lastSeenAt`, `createdAt`.
   - Indexes: `@@index([fingerprint])`, `@@index([organizationId])`.
   - **No foreign key relations declared!**

### API, Webhooks & Auditing Domain
8. **`ApiKey`** (`schema.prisma:139-155`)
   - Columns: `id` (PK), `organizationId` (FK Cascade), `keyPrefix`, `secretHash`, `name?`, `scopes` (`"extract:write,extract:read,templates:read"`), `status` (`"active"`), `expiresAt?`, `lastUsedAt?`, `createdAt`.
   - Indexes: `@@index([organizationId])`, `@@index([keyPrefix])`. *(Note: `keyPrefix` is NOT `@unique`!)*
9. **`Webhook`** (`schema.prisma:157-171`)
   - Columns: `id` (PK), `organizationId` (FK Cascade), `url`, `secret?`, `events` (`"extraction.completed,extraction.failed,extraction.review_required"`), `status` (`"active"`), `lastTriggeredAt?`, `lastResponseCode?`, `createdAt`.
   - Indexes: `@@index([organizationId])`.
10. **`AuditLog`** (`schema.prisma:173-189`)
    - Columns: `id` (PK), `organizationId` (FK Cascade), `actorId?` (FK -> `User` SetNull), `actorType` (`"user"`), `action`, `resourceType?`, `resourceId?`, `metadataJson?`, `timestamp`.
    - Indexes: `@@index([organizationId])`, `@@index([timestamp])`.

### Billing & Metering Domain
11. **`UsageLedger`** (`schema.prisma:206-223`)
    - Columns: `id` (PK), `organizationId`, `userId?`, `templateId?`, `jobId`, `billablePages` (`1`), `tierMixJson?`, `modelUsed?`, `costInrEstimate?` (Float), `createdAt`.
    - Indexes: `@@index([organizationId, createdAt])`, `@@index([templateId, createdAt])`, `@@index([jobId])`.
    - **No foreign key relations declared; `jobId` is NOT `@unique`!**
12. **`Plan`** (`schema.prisma:225-233`)
    - Columns: `id` (PK), `code` (`@unique`: `guest|free|starter|pro|b2b`), `name`, `createdAt`.
13. **`PlanLimit`** (`schema.prisma:235-247`)
    - Columns: `id` (PK), `planId` (`@unique` FK Cascade), `maxPagesPerJob` (`10`), `maxFileBytes` (`10485760`), `maxJobsLifetime?`, `maxPagesMonth?`, `cameraPageMultiplier` (`1.5`), `priceInrPaise` (`0`), `pagesGranted` (`0`).
14. **`Subscription`** (`schema.prisma:249-266`)
    - Columns: `id` (PK), `organizationId` (FK Cascade), `planId` (FK -> `Plan`), `status` (`"active"`), `razorpayOrderId?`, `razorpayPaymentId?`, `razorpaySignature?`, `currentPeriodEnd?`, `pagesRemainingMonth` (`0`), `createdAt`, `updatedAt`.
    - Indexes: `@@index([organizationId])`, `@@index([razorpayOrderId])`.

---

## 3. Database Audit Findings (Integrity, Concurrency & Scalability)

### Data Integrity & Missing Relationships
1. **Unconstrained Foreign References:** `UsageLedger` and `DocumentMemory` lack `@relation` constraints to `Organization`, `Template`, `User`, and `Job`. Deleting a `Template` sets `Job.templateId = NULL` while leaving dangling `templateId` references in `UsageLedger` and `DocumentMemory`.
2. **Stringly-Typed JSON Instead of `Json` / `Jsonb`:** All structured payloads (`fieldsJson`, `classificationJson`, `extractedJson`, `confidenceJson`, `rulesJson`, `tierMixJson`) are stored as plain `TEXT` (`String`), preventing Postgres JSONB indexing or partial JSON queries.
3. **Duplicate / Ambiguous Keys:**
   - `ApiKey.keyPrefix` is only 8 hex chars (`32 bits`) and non-unique, yet `api-auth.ts:41` uses `findFirst({ where: { keyPrefix } })`.
   - `UsageLedger.jobId` is non-unique; concurrent retries of `/api/internal/job-events` can pass `findFirst` check (`job-events/route.ts:37-38`) and create duplicate billing rows!
   - `DocumentMemory` lacks a unique constraint on `(organizationId, templateId, fingerprint)`.
4. **Missing Spec Entities (`product-spec/brd/DATA-MODEL.md`):** `PageProfile`, `DetectedField`, `CustomFieldAttempt`, `Webhook.templateFilterJson`, and `Template.fingerprintHintsJson` are embedded as JSON blobs on `Job` / omitted.

### Missing Indexes & Inefficient Query Patterns
1. **Composite Index Missing on `Job`:** Worker polling queries `WHERE status = 'queued' ORDER BY "createdAt" ASC` (`apps/worker/app/db.py:42-45`), while `Job` only has single-column `@@index([status])` and `@@index([createdAt])`. Adding `@@index([status, createdAt])` avoids sort scans as table size grows.
2. **Composite Index Missing on `Job` for Tenant Listing & Retention:**
   - `GET /api/jobs` filters `(organizationId) ORDER BY createdAt DESC`; `GET /api/v1/extractions` filters `(organizationId, channel) ORDER BY createdAt DESC` -> add `@@index([organizationId, channel, createdAt])`.
   - `purgeExpiredExtractions` (`ops.ts:55-68`) scans `retentionUntil <= now` or `completedAt <= 90d` -> lacks `@@index([retentionUntil])` and `@@index([completedAt])`.
3. **`getOrgQuotaSnapshot` / `ensurePlansSeeded` N+1 Overhead:** `getPlanByCode` (`plans.ts:100-106`) calls `ensurePlansSeeded()` on **every single upload or status request**, running up to 5 sequential `findUnique` queries against `Plan` each time!
4. **N+1 Updates in Ops (`ops.ts:24-48` & `73-99`):** `sweepStuckJobs` and `purgeExpiredExtractions` loop up to 200–500 jobs sequentially with individual `job.update` + `auditLog.create` round-trips instead of batched transactions.

### Concurrency & Transaction Risks
1. **Non-Transactional Multi-Table Writes:** `POST /api/auth/signup` (`signup/route.ts:42-63`) creates `Organization`, `User`, `OrganizationMember`, and `AuditLog` in 4 separate awaits without `db.$transaction(...)`. Failure midway leaves orphan `Organization` rows.
2. **Non-Atomic Quota & Balance Decrement (`billing.ts:151-158`, `quota.ts:85-97`):**
   - `consumePages` does read-then-write in JavaScript (`Math.max(0, sub.pagesRemainingMonth - pages)`), losing updates under parallel extractions!
   - `bumpAuthQuota` increments `User.freeJobsUsed` with no conditional `WHERE freeJobsUsed < limit`, allowing parallel requests from the same account to exceed the 7-job free cap.
3. **Database Clock Skew Workaround Needed Elsewhere:** `ops.ts:8-15` uses Postgres `NOW()` for `sweepStuckJobs` (`timestamp without time zone` created by Prisma), whereas `purgeExpiredExtractions` (`ops.ts:54`) passes Node `new Date()` into Prisma comparisons, risking timezone drift between Node and Postgres!

### Safe Migration Strategy for Any Schema Change
1. Baseline existing pushed schema into Prisma Migrations (`prisma migrate diff --from-empty --to-schema-datamodel ...`) before altering production tables.
2. Add new indexes (`CREATE INDEX CONCURRENTLY`), nullable/default columns, or foreign keys (`NOT VALID` followed by `VALIDATE CONSTRAINT`) without table locks.
3. Never drop `Job` columns until `apps/worker/app/*.py` raw SQL strings are updated in lockstep.

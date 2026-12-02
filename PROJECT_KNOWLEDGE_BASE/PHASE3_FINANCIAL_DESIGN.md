# Phase 3 — Financial Domain & Quota Architecture Design

> **Status:** Approved Engineering Design (Step 1 of Phase 3)  
> **Scope:** Atomic Quota Management, Reservation-Based Job Billing, Credit-Lot Entitlements, Razorpay Payment Inbox, Immutable Paise UsageLedger, Plan-Limit Enforcement, Guest Isolation, and Financial Reconciliation.

---

## 1. Baseline Audit & Confirmed Defects (Pre-Phase 3)

1. **Race Condition in `consumePages()` (`apps/web/src/backend/billing.ts:288-296`):**
   - Reads `sub.pagesRemainingMonth`, computes `Math.max(0, sub.pagesRemainingMonth - pages)` in Node memory, and writes back unconditionally. Concurrent completions overwrite each other and allow overspending beyond remaining credits.
2. **Upfront & Failed-Job Charging (`jobs/route.ts:216-217`, `internal/job-events/route.ts:61-80`):**
   - `bumpAuthQuota` and `bumpGuestQuota` increment `freeJobsUsed` / `usedJobs` immediately upon upload before parsing or extraction succeeds.
   - `POST /api/internal/job-events` writes `UsageLedger` and deducts paid pages via `consumePages` on **both** `extraction.completed` and `extraction.failed`.
   - `sweepStuckJobs()` (`ops.ts:25-49`) marks stuck jobs `failed` without releasing any quota.
3. **Orphaned Page-Pack / Subscription Balances (`billing.ts:32-40, 95-103`):**
   - Every checkout creates a new `Subscription` row, while `getActiveSubscription()` queries `findFirst({ orderBy: { createdAt: 'desc' } })`. Buying a new pack or upgrading plans orphans any remaining `pagesRemainingMonth` on earlier purchases.
4. **Floating-Point & Non-Unique `UsageLedger` (`prisma/schema.prisma:214-228`, `usage.ts:15-39`):**
   - `costInrEstimate` is IEEE-754 `Float?`; `jobId` has no unique constraint; ledger rows lack event classifications (`reserved`, `consumed`, `released`, `refunded`, `entitlement_granted`); `organizationId` is non-nullable (preventing isolated guest usage ledger attribution).
5. **Unenforced `PlanLimit` & Filename-Inferred Camera Billing (`storage/index.ts:39,185`, `pipeline.py:67`):**
   - Upload size is hardcoded to `10 MB` instead of `PlanLimit.maxFileBytes` (20 MB Starter, 50 MB Pro/B2B).
   - `PlanLimit.maxPagesPerJob` (5 Guest, 10 Free, 50 Starter, 100 Pro, 200 B2B) is never enforced in web or worker.
   - Camera `1.5x` multiplier is inferred from `"camera" in path.name.lower()` instead of explicit `capture_source` metadata.
   - Free B2C (`User.freeJobsUsed < 7`) and Free B2B API (`UsageLedger.count < 7`) track separate counters, permitting quota bypass across channels/users.
6. **Non-Atomic Guest Trial (`quota.ts:134-170`):**
   - Concurrent guest uploads both pass `guest.usedJobs < 1` before `bumpGuestQuota()` executes.
7. **Order Price Drift & Missing Webhook Inbox (`billing.ts:177-202`, `razorpay/webhook/route.ts`):**
   - `Subscription` does not snapshot `expectedAmountPaise` / `expectedCurrency` at order creation; webhook delivery lacks a durable `PaymentEvent` inbox for event-ID deduplication, attempt tracking, and out-of-order state protection.

---

## 2. Credit & Entitlement Model

Nunexa separates **plan tier rules** (`Plan` + `PlanLimit`) from **spendable credit pools** (`CreditLot`):

| Credit / Allowance Type | Owner | Unit | Expiration Policy | Storage & Tracking |
|---|---|---|---|---|
| **Guest Trial** | `GuestSession` (`nunexa_guest` SHA-256) | `1` lifetime job (`<= 5` pages) | Session retention (non-renewing) | `GuestSession.usedJobs` + `reservedJobs` + `QuotaReservation` |
| **Free Lifetime Allowance** | `Organization` (+ `User.freeJobsUsed` sync) | `7` lifetime jobs (`<= 10` pages/job) | Non-expiring lifetime grant | `Organization.freeJobsUsed` + `freeJobsReserved` (synced with `User.freeJobsUsed`) + `QuotaReservation` |
| **Recurring Subscription Lot** (`starter`, `pro`, `b2b`) | `Organization` | Billable pages (`100`, `1000`, `5000`) | Expires at `Subscription.currentPeriodEnd` (`+30d`) | `CreditLot` (`lotType = 'subscription_monthly'`) |
| **Prepaid Page Pack Lot** (`pack_100`, `pack_500`, `pack_2500`) | `Organization` | Billable pages (`100`, `500`, `2500`) | Non-expiring (`expiresAt = null`, unless promo expiry set) | `CreditLot` (`lotType = 'page_pack'`) |

### Deterministic Consumption Order
1. **Paid `CreditLot`s** (`status = 'active'`, `remainingPages > 0`, `startsAt <= now`, `expiresAt IS NULL OR expiresAt > now`):
   - **Expiring lots first (FEFO):** `expiresAt ASC NULLS LAST` — monthly subscription credits expiring at period end are always consumed before non-expiring prepaid page-pack credits.
   - **FIFO tie-breaker:** `createdAt ASC, id ASC`.
   - Single reservations can span multiple lots atomically (`allocationsJson` records exact `{ lotId, pages }` pairs so releases/refunds restore exact lots).
2. **Free Lifetime Allowance:** Used only when no active paid `CreditLot` has remaining pages (`totalPaidAvailable === 0`) AND the organization has not previously exhausted its 7 lifetime free extractions (`effectiveFreeUsed + freeJobsReserved < 7`). If an org has `1..N-1` paid pages left and requests `N` pages (`N > available`), it fails with `402 INSUFFICIENT_QUOTA` rather than silently mixing paid and free units.
3. **Expired Subscription Behaviour:** If an organization's recurring subscription has expired (`currentPeriodEnd <= now`), no unexpired `page_pack` credits remain, and free allowance is exhausted (or subscription renewal is required), requests fail with `402 SUBSCRIPTION_EXPIRED` (or `402 PAYMENT_REQUIRED` when `Subscription.status = 'past_due'`).

---

## 3. Job Billing & Quota State Machine

```
  Upload Request ──► [1. Validate Plan Limits: maxFileBytes, magic bytes, server page scan <= maxPagesPerJob]
                                │
                                ▼
                     [2. Atomic DB Transaction: reserveQuotaForJob(jobId)]
                         • Lock CreditLots (FOR UPDATE) / Org / GuestSession
                         • Deduct remainingPages -> reservedPages (CHECK >= 0)
                         • Insert QuotaReservation (status = 'reserved', jobId UNIQUE)
                         • Append UsageLedger (eventType = 'quota_reserved', idempotencyKey = 'reserve:<jobId>')
                                │
          ┌─────────────────────┴──────────────────────┐
          │ storage upload fails                       │ queued -> worker parse
          ▼                                            ▼
  [releaseQuotaReservation]               [3. Worker Parse (PyMuPDF / Pillow)]
  status = 'released'                         • Verify actual pages <= maxPagesPerJob
  restore exact lot pages                     • Reconcile billablePages delta if needed
                                              • Transient error (attempt < maxAttempts):
                                                requeue & RETAIN reservation
                                                       │
                          ┌────────────────────────────┼────────────────────────────┐
                          │ terminal parse/extract     │ cancel / stuck sweeper     │ extraction.completed
                          │ failure                    │                            ▼
                          ▼                            ▼                  [4. commitQuotaReservation]
                     [5. releaseQuotaReservation(jobId)]                      • status: 'reserved' -> 'committed'
                         • status: 'reserved' -> 'released'                   • reservedPages -> consumedPages
                         • restore CreditLot.remainingPages                   • Append UsageLedger ('quota_consumed',
                         • Append UsageLedger ('quota_released')                integer costInrPaise)
```

---

## 4. Payment & Razorpay Lifecycle State Machine

1. **Order Creation (`createCheckoutOrder`):**
   - Snapshots `expectedAmountPaise`, `expectedCurrency = 'INR'`, `pagesGranted`, and `purchaseKind` (`'subscription'` | `'page_pack'`) on `Subscription` (`status = 'pending'`, `razorpayOrderId @unique`).
2. **Webhook Inbox (`PaymentEvent`):**
   - Raw-body HMAC-SHA256 verified first (`503` if `RAZORPAY_WEBHOOK_SECRET` unset, `401` on invalid signature).
   - `PaymentEvent` keyed by `providerEventId @unique` tracks `processing | processed | ignored | failed` and `attempts`.
   - Duplicate webhooks for `processed` events return `200 { ok: true, already_processed: true }`.
   - Failed fulfillment sets `PaymentEvent.status = 'failed'` and propagates error so Razorpay can safely retry.
   - Out-of-order `payment.failed` events never downgrade an already `active`/`fulfilled` order.
3. **Fulfillment Transaction (`activateSubscription`):**
   - Verifies `INR` currency, exact `expectedAmountPaise`, `order_id` match, and global `razorpayPaymentId @unique` replay check.
   - For `'subscription'` plans: transitions prior `active` recurring subscriptions for the org to `'superseded'` **without** touching their unexpired `CreditLot` balances, activates the new `Subscription`, creates a `CreditLot(lotType = 'subscription_monthly', expiresAt = periodEnd)`, and appends `UsageLedger(eventType = 'entitlement_granted')` + `AuditLog`.
   - For `'page_pack'` plans: leaves existing `active` recurring `Subscription` intact, marks pack order `'active'`, creates a non-expiring `CreditLot(lotType = 'page_pack', expiresAt = null)`, and appends `UsageLedger(eventType = 'entitlement_granted')` + `AuditLog`.

---

## 5. Required Database Constraints & Schema Additions

1. **`CreditLot`:**
   - `@@unique([sourceType, sourceId])` — prevents duplicate entitlement creation per order/renewal.
   - PostgreSQL `CHECK ("remainingPages" >= 0 AND "reservedPages" >= 0 AND "consumedPages" >= 0 AND "grantedPages" >= 0)`.
   - `@@index([organizationId, status, expiresAt, createdAt])`.
2. **`QuotaReservation`:**
   - `jobId String @unique` & `idempotencyKey String @unique` — strictly one reservation lifecycle per job.
   - PostgreSQL `CHECK ("reservedPages" >= 0)`.
3. **`PaymentEvent`:**
   - `providerEventId String @unique` — durable webhook deduplication.
4. **`Subscription`:**
   - `razorpayOrderId String? @unique`, `razorpayPaymentId String? @unique`.
   - Snapshot columns: `purchaseKind`, `expectedAmountPaise`, `expectedCurrency`, `grantedPages`, `currentPeriodStart`, `canceledAt`, `cancelReason`.
5. **`UsageLedger`:**
   - Nullable `organizationId` + `guestSessionId` + nullable `jobId`.
   - `idempotencyKey String? @unique`, `eventType`, `pagesDelta`, `unitCostPaise`, `costInrPaise`, `amountPaidPaise`, `fundingSource`, `planCode`, `creditLotId`, `subscriptionId`, `paymentId`, `allocationsJson`, `compensatesLedgerId`.
   - PostgreSQL trigger `prevent_usage_ledger_mutation` blocking `UPDATE` and `DELETE` on `"UsageLedger"`.
6. **`Organization`, `GuestSession`, `Job`:**
   - `Organization`: `freeJobsUsed Int @default(0)`, `freeJobsReserved Int @default(0)` (`CHECK >= 0`).
   - `GuestSession`: `reservedJobs Int @default(0)`, `convertedToUserId String?` (`CHECK ("usedJobs" >= 0 AND "reservedJobs" >= 0)`).
   - `Job`: `captureSource String @default("upload")`, `attemptCount Int @default(0)`, `maxAttempts Int @default(2)`.

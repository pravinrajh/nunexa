-- Phase 3: Billing, Quota Management & Financial Integrity
-- Non-destructive schema evolution, pre-flight duplicate checks, safe backfills, non-negative CHECK invariants, and UsageLedger immutability trigger.

-- 0) Pre-flight duplicate verification before adding UNIQUE constraints on Subscription order/payment references
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Subscription"
    WHERE "razorpayOrderId" IS NOT NULL
    GROUP BY "razorpayOrderId"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Migration halted: duplicate Subscription.razorpayOrderId records exist. Run scripts/db_audit_duplicates.mjs to inspect before migrating.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Subscription"
    WHERE "razorpayPaymentId" IS NOT NULL
    GROUP BY "razorpayPaymentId"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Migration halted: duplicate Subscription.razorpayPaymentId records exist. Run scripts/db_audit_duplicates.mjs to inspect before migrating.';
  END IF;
END $$;

-- 1) Organization & GuestSession atomic free/trial reservation counters
ALTER TABLE "Organization"
  ADD COLUMN IF NOT EXISTS "freeJobsUsed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "freeJobsReserved" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "GuestSession"
  ADD COLUMN IF NOT EXISTS "reservedJobs" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "convertedToUserId" TEXT,
  ADD COLUMN IF NOT EXISTS "convertedAt" TIMESTAMP(3);

-- Backfill Organization.freeJobsUsed conservatively from member User.freeJobsUsed so existing free usage is preserved
UPDATE "Organization" o
SET "freeJobsUsed" = GREATEST(
  o."freeJobsUsed",
  COALESCE((
    SELECT MAX(u."freeJobsUsed")
    FROM "OrganizationMember" om
    JOIN "User" u ON u.id = om."userId"
    WHERE om."organizationId" = o.id
  ), 0)
);

-- 2) Job explicit capture source and worker retry tracking
ALTER TABLE "Job"
  ADD COLUMN IF NOT EXISTS "captureSource" TEXT NOT NULL DEFAULT 'upload',
  ADD COLUMN IF NOT EXISTS "attemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "maxAttempts" INTEGER NOT NULL DEFAULT 2;

-- 3) Plan & PlanLimit metadata for recurring subscriptions vs prepaid page packs
ALTER TABLE "Plan"
  ADD COLUMN IF NOT EXISTS "planType" TEXT NOT NULL DEFAULT 'subscription',
  ADD COLUMN IF NOT EXISTS "billingPeriodDays" INTEGER;

UPDATE "Plan" SET "planType" = 'free', "billingPeriodDays" = NULL WHERE code IN ('guest', 'free');
UPDATE "Plan" SET "planType" = 'subscription', "billingPeriodDays" = 30 WHERE code IN ('starter', 'pro', 'b2b') AND "billingPeriodDays" IS NULL;

ALTER TABLE "PlanLimit"
  ADD COLUMN IF NOT EXISTS "creditValidityDays" INTEGER;

-- 4) Subscription order snapshots & uniqueness constraints
ALTER TABLE "Subscription"
  ADD COLUMN IF NOT EXISTS "purchaseKind" TEXT NOT NULL DEFAULT 'subscription',
  ADD COLUMN IF NOT EXISTS "expectedAmountPaise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "expectedCurrency" TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS "grantedPages" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "currentPeriodStart" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "canceledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "cancelReason" TEXT;

UPDATE "Subscription" s
SET
  "expectedAmountPaise" = CASE WHEN s."expectedAmountPaise" = 0 THEN COALESCE(pl."priceInrPaise", 0) ELSE s."expectedAmountPaise" END,
  "grantedPages" = CASE WHEN s."grantedPages" = 0 THEN COALESCE(pl."pagesGranted", 0) ELSE s."grantedPages" END,
  "currentPeriodStart" = COALESCE(s."currentPeriodStart", s."createdAt")
FROM "PlanLimit" pl
WHERE pl."planId" = s."planId";

CREATE UNIQUE INDEX IF NOT EXISTS "Subscription_razorpayOrderId_key" ON "Subscription"("razorpayOrderId");
CREATE UNIQUE INDEX IF NOT EXISTS "Subscription_razorpayPaymentId_key" ON "Subscription"("razorpayPaymentId");

-- 5) CreditLot entitlement table
CREATE TABLE IF NOT EXISTS "CreditLot" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "lotType" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "subscriptionId" TEXT,
  "planCode" TEXT NOT NULL,
  "orderId" TEXT,
  "paymentId" TEXT,
  "amountPaidPaise" INTEGER NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'INR',
  "grantedPages" INTEGER NOT NULL,
  "remainingPages" INTEGER NOT NULL,
  "reservedPages" INTEGER NOT NULL DEFAULT 0,
  "consumedPages" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'active',
  "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3),
  "metadataJson" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CreditLot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CreditLot_non_negative_chk" CHECK (
    "grantedPages" >= 0 AND "remainingPages" >= 0 AND "reservedPages" >= 0 AND "consumedPages" >= 0
  ),
  CONSTRAINT "CreditLot_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CreditLot_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "CreditLot_sourceType_sourceId_key" ON "CreditLot"("sourceType", "sourceId");
CREATE INDEX IF NOT EXISTS "CreditLot_organizationId_status_expiresAt_createdAt_idx" ON "CreditLot"("organizationId", "status", "expiresAt", "createdAt");
CREATE INDEX IF NOT EXISTS "CreditLot_subscriptionId_idx" ON "CreditLot"("subscriptionId");
CREATE INDEX IF NOT EXISTS "CreditLot_paymentId_idx" ON "CreditLot"("paymentId");

-- Idempotent backfill of existing active Subscriptions into CreditLot so zero historical page balances are lost
INSERT INTO "CreditLot" (
  "id", "organizationId", "lotType", "sourceType", "sourceId", "subscriptionId",
  "planCode", "orderId", "paymentId", "amountPaidPaise", "currency",
  "grantedPages", "remainingPages", "reservedPages", "consumedPages",
  "status", "startsAt", "expiresAt", "metadataJson", "createdAt", "updatedAt"
)
SELECT
  'clot_bf_' || s."id",
  s."organizationId",
  CASE WHEN s."purchaseKind" = 'page_pack' THEN 'page_pack' ELSE 'subscription_monthly' END,
  'subscription_order',
  s."id",
  s."id",
  p."code",
  s."razorpayOrderId",
  s."razorpayPaymentId",
  s."expectedAmountPaise",
  s."expectedCurrency",
  GREATEST(s."grantedPages", s."pagesRemainingMonth"),
  GREATEST(0, s."pagesRemainingMonth"),
  0,
  GREATEST(0, GREATEST(s."grantedPages", s."pagesRemainingMonth") - GREATEST(0, s."pagesRemainingMonth")),
  CASE
    WHEN s."currentPeriodEnd" IS NOT NULL AND s."currentPeriodEnd" <= CURRENT_TIMESTAMP THEN 'expired'
    WHEN s."pagesRemainingMonth" <= 0 THEN 'exhausted'
    ELSE 'active'
  END,
  COALESCE(s."currentPeriodStart", s."createdAt"),
  s."currentPeriodEnd",
  '{"backfilled":true}',
  s."createdAt",
  CURRENT_TIMESTAMP
FROM "Subscription" s
JOIN "Plan" p ON p."id" = s."planId"
WHERE s."status" = 'active'
ON CONFLICT ("sourceType", "sourceId") DO NOTHING;

-- 6) QuotaReservation table
CREATE TABLE IF NOT EXISTS "QuotaReservation" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "organizationId" TEXT,
  "userId" TEXT,
  "guestSessionId" TEXT,
  "fundingSource" TEXT NOT NULL,
  "planCode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'reserved',
  "reservedPages" INTEGER NOT NULL,
  "committedPages" INTEGER NOT NULL DEFAULT 0,
  "releasedPages" INTEGER NOT NULL DEFAULT 0,
  "refundedPages" INTEGER NOT NULL DEFAULT 0,
  "allocationsJson" TEXT NOT NULL DEFAULT '[]',
  "releaseReason" TEXT,
  "committedAt" TIMESTAMP(3),
  "releasedAt" TIMESTAMP(3),
  "refundedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "QuotaReservation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "QuotaReservation_non_negative_chk" CHECK (
    "reservedPages" >= 0 AND "committedPages" >= 0 AND "releasedPages" >= 0 AND "refundedPages" >= 0
  ),
  CONSTRAINT "QuotaReservation_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "QuotaReservation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "QuotaReservation_guestSessionId_fkey" FOREIGN KEY ("guestSessionId") REFERENCES "GuestSession"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "QuotaReservation_jobId_key" ON "QuotaReservation"("jobId");
CREATE UNIQUE INDEX IF NOT EXISTS "QuotaReservation_idempotencyKey_key" ON "QuotaReservation"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "QuotaReservation_organizationId_status_createdAt_idx" ON "QuotaReservation"("organizationId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "QuotaReservation_guestSessionId_status_idx" ON "QuotaReservation"("guestSessionId", "status");
CREATE INDEX IF NOT EXISTS "QuotaReservation_status_createdAt_idx" ON "QuotaReservation"("status", "createdAt");

-- 7) PaymentEvent durable webhook & payment inbox table
CREATE TABLE IF NOT EXISTS "PaymentEvent" (
  "id" TEXT NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'razorpay',
  "providerEventId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "organizationId" TEXT,
  "subscriptionId" TEXT,
  "razorpayOrderId" TEXT,
  "razorpayPaymentId" TEXT,
  "amountPaise" INTEGER,
  "currency" TEXT,
  "status" TEXT NOT NULL DEFAULT 'processing',
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "payloadHash" TEXT NOT NULL,
  "failureCode" TEXT,
  "failureReason" TEXT,
  "processedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "PaymentEvent_providerEventId_key" ON "PaymentEvent"("providerEventId");
CREATE INDEX IF NOT EXISTS "PaymentEvent_razorpayOrderId_idx" ON "PaymentEvent"("razorpayOrderId");
CREATE INDEX IF NOT EXISTS "PaymentEvent_razorpayPaymentId_idx" ON "PaymentEvent"("razorpayPaymentId");
CREATE INDEX IF NOT EXISTS "PaymentEvent_organizationId_createdAt_idx" ON "PaymentEvent"("organizationId", "createdAt");
CREATE INDEX IF NOT EXISTS "PaymentEvent_status_createdAt_idx" ON "PaymentEvent"("status", "createdAt");

-- 8) UsageLedger non-destructive financial columns, integer paise backfill, and immutability trigger
ALTER TABLE "UsageLedger"
  ALTER COLUMN "organizationId" DROP NOT NULL,
  ALTER COLUMN "jobId" DROP NOT NULL;

ALTER TABLE "UsageLedger"
  ADD COLUMN IF NOT EXISTS "guestSessionId" TEXT,
  ADD COLUMN IF NOT EXISTS "eventType" TEXT NOT NULL DEFAULT 'quota_consumed',
  ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT,
  ADD COLUMN IF NOT EXISTS "pagesDelta" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "unitCostPaise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "costInrPaise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "amountPaidPaise" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "currency" TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS "fundingSource" TEXT,
  ADD COLUMN IF NOT EXISTS "planCode" TEXT,
  ADD COLUMN IF NOT EXISTS "creditLotId" TEXT,
  ADD COLUMN IF NOT EXISTS "subscriptionId" TEXT,
  ADD COLUMN IF NOT EXISTS "paymentId" TEXT,
  ADD COLUMN IF NOT EXISTS "allocationsJson" TEXT,
  ADD COLUMN IF NOT EXISTS "compensatesLedgerId" TEXT;

-- Backfill integer paise and unique idempotency keys on existing historical rows BEFORE installing immutability trigger
UPDATE "UsageLedger"
SET
  "costInrPaise" = ROUND(COALESCE("costInrEstimate", 0) * 100)::INTEGER,
  "unitCostPaise" = CASE
    WHEN "billablePages" > 0 THEN ROUND((COALESCE("costInrEstimate", 0) * 100) / "billablePages")::INTEGER
    ELSE 0
  END,
  "idempotencyKey" = COALESCE("idempotencyKey", 'legacy_ledger:' || "id")
WHERE "idempotencyKey" IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'UsageLedger_organizationId_fkey'
  ) THEN
    ALTER TABLE "UsageLedger"
      ADD CONSTRAINT "UsageLedger_organizationId_fkey"
      FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'UsageLedger_guestSessionId_fkey'
  ) THEN
    ALTER TABLE "UsageLedger"
      ADD CONSTRAINT "UsageLedger_guestSessionId_fkey"
      FOREIGN KEY ("guestSessionId") REFERENCES "GuestSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "UsageLedger_idempotencyKey_key" ON "UsageLedger"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "UsageLedger_organizationId_eventType_createdAt_idx" ON "UsageLedger"("organizationId", "eventType", "createdAt");
CREATE INDEX IF NOT EXISTS "UsageLedger_guestSessionId_createdAt_idx" ON "UsageLedger"("guestSessionId", "createdAt");
CREATE INDEX IF NOT EXISTS "UsageLedger_subscriptionId_idx" ON "UsageLedger"("subscriptionId");
CREATE INDEX IF NOT EXISTS "UsageLedger_creditLotId_idx" ON "UsageLedger"("creditLotId");
CREATE INDEX IF NOT EXISTS "UsageLedger_paymentId_idx" ON "UsageLedger"("paymentId");

-- 9) Non-negative balance CHECK constraints on Organization, GuestSession, User, and Subscription
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Organization_free_jobs_non_negative_chk') THEN
    ALTER TABLE "Organization"
      ADD CONSTRAINT "Organization_free_jobs_non_negative_chk"
      CHECK ("freeJobsUsed" >= 0 AND "freeJobsReserved" >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GuestSession_jobs_non_negative_chk') THEN
    ALTER TABLE "GuestSession"
      ADD CONSTRAINT "GuestSession_jobs_non_negative_chk"
      CHECK ("usedJobs" >= 0 AND "reservedJobs" >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'User_free_jobs_non_negative_chk') THEN
    ALTER TABLE "User"
      ADD CONSTRAINT "User_free_jobs_non_negative_chk"
      CHECK ("freeJobsUsed" >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Subscription_pages_non_negative_chk') THEN
    ALTER TABLE "Subscription"
      ADD CONSTRAINT "Subscription_pages_non_negative_chk"
      CHECK ("pagesRemainingMonth" >= 0 AND "expectedAmountPaise" >= 0 AND "grantedPages" >= 0);
  END IF;
END $$;

-- 10) Immutability trigger on UsageLedger (append-only financial ledger; corrections require compensating entries)
CREATE OR REPLACE FUNCTION prevent_usage_ledger_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'UsageLedger is immutable: % is prohibited. Insert a compensating UsageLedger entry instead.', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "UsageLedger_immutable_trg" ON "UsageLedger";
CREATE TRIGGER "UsageLedger_immutable_trg"
BEFORE UPDATE OR DELETE ON "UsageLedger"
FOR EACH ROW EXECUTE FUNCTION prevent_usage_ledger_mutation();

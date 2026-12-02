-- Phase 6: Platform scale — events, webhook outbox, workflows, invites, job metrics
-- Non-destructive: CREATE TABLE / ADD COLUMN IF NOT EXISTS only.

-- Job AI economics columns
ALTER TABLE "Job" ADD COLUMN IF NOT EXISTS "estimatedCostPaise" INTEGER;
ALTER TABLE "Job" ADD COLUMN IF NOT EXISTS "processingMetricsJson" TEXT;

-- Webhook consecutive failure counter
ALTER TABLE "Webhook" ADD COLUMN IF NOT EXISTS "consecutiveFailures" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "OrganizationInvite" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "role" TEXT NOT NULL DEFAULT 'member',
  "tokenHash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "invitedByUserId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "acceptedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrganizationInvite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "OrganizationInvite_tokenHash_key" ON "OrganizationInvite"("tokenHash");
CREATE INDEX IF NOT EXISTS "OrganizationInvite_organizationId_status_idx" ON "OrganizationInvite"("organizationId", "status");
CREATE INDEX IF NOT EXISTS "OrganizationInvite_email_idx" ON "OrganizationInvite"("email");

DO $$ BEGIN
  ALTER TABLE "OrganizationInvite"
    ADD CONSTRAINT "OrganizationInvite_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "PlatformEvent" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT,
  "jobId" TEXT,
  "workflowRunId" TEXT,
  "eventType" TEXT NOT NULL,
  "eventVersion" INTEGER NOT NULL DEFAULT 1,
  "idempotencyKey" TEXT NOT NULL,
  "payloadJson" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PlatformEvent_idempotencyKey_key" ON "PlatformEvent"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "PlatformEvent_organizationId_createdAt_idx" ON "PlatformEvent"("organizationId", "createdAt");
CREATE INDEX IF NOT EXISTS "PlatformEvent_eventType_createdAt_idx" ON "PlatformEvent"("eventType", "createdAt");
CREATE INDEX IF NOT EXISTS "PlatformEvent_jobId_idx" ON "PlatformEvent"("jobId");

DO $$ BEGIN
  ALTER TABLE "PlatformEvent"
    ADD CONSTRAINT "PlatformEvent_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "PlatformEvent"
    ADD CONSTRAINT "PlatformEvent_jobId_fkey"
    FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "WebhookDelivery" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "webhookId" TEXT,
  "platformEventId" TEXT,
  "eventType" TEXT NOT NULL,
  "targetUrl" TEXT NOT NULL,
  "payloadJson" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastAttemptAt" TIMESTAMP(3),
  "lastStatusCode" INTEGER,
  "lastError" TEXT,
  "deliveredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "WebhookDelivery_status_nextAttemptAt_idx" ON "WebhookDelivery"("status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "WebhookDelivery_organizationId_createdAt_idx" ON "WebhookDelivery"("organizationId", "createdAt");
CREATE INDEX IF NOT EXISTS "WebhookDelivery_webhookId_idx" ON "WebhookDelivery"("webhookId");

DO $$ BEGIN
  ALTER TABLE "WebhookDelivery"
    ADD CONSTRAINT "WebhookDelivery_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WebhookDelivery"
    ADD CONSTRAINT "WebhookDelivery_webhookId_fkey"
    FOREIGN KEY ("webhookId") REFERENCES "Webhook"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WebhookDelivery"
    ADD CONSTRAINT "WebhookDelivery_platformEventId_fkey"
    FOREIGN KEY ("platformEventId") REFERENCES "PlatformEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "WorkflowDefinition" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "documentType" TEXT NOT NULL DEFAULT 'invoice',
  "version" INTEGER NOT NULL DEFAULT 1,
  "isBuiltin" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "stepsJson" TEXT NOT NULL DEFAULT '[]',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WorkflowDefinition_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowDefinition_organizationId_code_version_key"
  ON "WorkflowDefinition"("organizationId", "code", "version");
CREATE INDEX IF NOT EXISTS "WorkflowDefinition_organizationId_isActive_idx"
  ON "WorkflowDefinition"("organizationId", "isActive");

DO $$ BEGIN
  ALTER TABLE "WorkflowDefinition"
    ADD CONSTRAINT "WorkflowDefinition_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "WorkflowRun" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "workflowDefinitionId" TEXT NOT NULL,
  "jobId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "currentStep" TEXT,
  "inputJson" TEXT,
  "outputJson" TEXT,
  "errorCode" TEXT,
  "errorMessage" TEXT,
  "idempotencyKey" TEXT,
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WorkflowRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowRun_idempotencyKey_key" ON "WorkflowRun"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "WorkflowRun_organizationId_createdAt_idx" ON "WorkflowRun"("organizationId", "createdAt");
CREATE INDEX IF NOT EXISTS "WorkflowRun_status_createdAt_idx" ON "WorkflowRun"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "WorkflowRun_jobId_idx" ON "WorkflowRun"("jobId");

DO $$ BEGIN
  ALTER TABLE "WorkflowRun"
    ADD CONSTRAINT "WorkflowRun_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WorkflowRun"
    ADD CONSTRAINT "WorkflowRun_workflowDefinitionId_fkey"
    FOREIGN KEY ("workflowDefinitionId") REFERENCES "WorkflowDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WorkflowRun"
    ADD CONSTRAINT "WorkflowRun_jobId_fkey"
    FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "WorkflowStepRun" (
  "id" TEXT NOT NULL,
  "workflowRunId" TEXT NOT NULL,
  "stepKey" TEXT NOT NULL,
  "stepOrder" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "inputJson" TEXT,
  "outputJson" TEXT,
  "errorMessage" TEXT,
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WorkflowStepRun_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowStepRun_workflowRunId_stepKey_key" ON "WorkflowStepRun"("workflowRunId", "stepKey");
CREATE INDEX IF NOT EXISTS "WorkflowStepRun_workflowRunId_stepOrder_idx" ON "WorkflowStepRun"("workflowRunId", "stepOrder");

DO $$ BEGIN
  ALTER TABLE "WorkflowStepRun"
    ADD CONSTRAINT "WorkflowStepRun_workflowRunId_fkey"
    FOREIGN KEY ("workflowRunId") REFERENCES "WorkflowRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

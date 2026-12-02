-- Phase 2 Workstream 4: Safe non-destructive reliability indexes for polling, tenant listing, retention, and active subscriptions.

-- Worker polling (`SELECT id FROM "Job" WHERE status IN ('queued', 'queued_extract') ORDER BY "createdAt" ASC FOR UPDATE SKIP LOCKED`)
CREATE INDEX IF NOT EXISTS "Job_status_createdAt_idx" ON "Job"("status", "createdAt");

-- Tenant job listing (`GET /api/jobs` and `GET /api/v1/extractions`)
CREATE INDEX IF NOT EXISTS "Job_organizationId_createdAt_idx" ON "Job"("organizationId", "createdAt");
CREATE INDEX IF NOT EXISTS "Job_organizationId_channel_createdAt_idx" ON "Job"("organizationId", "channel", "createdAt");

-- Guest ownership lookups (`requireAuthorizedJob`)
CREATE INDEX IF NOT EXISTS "Job_guestSessionId_idx" ON "Job"("guestSessionId");

-- Retention purge sweeper (`purgeExpiredExtractions`)
CREATE INDEX IF NOT EXISTS "Job_retentionUntil_idx" ON "Job"("retentionUntil");
CREATE INDEX IF NOT EXISTS "Job_completedAt_idx" ON "Job"("completedAt");

-- Active subscription lookup (`getActiveSubscription`)
CREATE INDEX IF NOT EXISTS "Subscription_organizationId_status_createdAt_idx" ON "Subscription"("organizationId", "status", "createdAt");

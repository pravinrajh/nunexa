-- Track safe re-extract / retry attempts per job.
ALTER TABLE "Job" ADD COLUMN IF NOT EXISTS "retryCount" INTEGER NOT NULL DEFAULT 0;

-- Link webhook deliveries to the originating job for delivery audit.
ALTER TABLE "WebhookDelivery" ADD COLUMN IF NOT EXISTS "jobId" TEXT;
CREATE INDEX IF NOT EXISTS "WebhookDelivery_jobId_idx" ON "WebhookDelivery"("jobId");

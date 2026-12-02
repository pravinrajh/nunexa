-- Persist upload content hash for org-scoped duplicate detection.
ALTER TABLE "Job" ADD COLUMN IF NOT EXISTS "contentSha256" TEXT;

CREATE INDEX IF NOT EXISTS "Job_organizationId_contentSha256_idx"
  ON "Job"("organizationId", "contentSha256");

CREATE TABLE "Job" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "projectId" TEXT NOT NULL,
  "assetId" TEXT NOT NULL,
  "type" TEXT NOT NULL DEFAULT 'TRANSCRIBE',
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "activeKey" TEXT,
  "model" TEXT NOT NULL,
  "language" TEXT NOT NULL DEFAULT 'auto',
  "progress" REAL NOT NULL DEFAULT 0,
  "stage" TEXT NOT NULL DEFAULT 'Waiting for worker',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "ownerId" TEXT,
  "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
  "error" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "startedAt" DATETIME,
  "finishedAt" DATETIME,
  CONSTRAINT "Job_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Job_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Job_activeKey_key" ON "Job"("activeKey");
CREATE INDEX "Job_status_createdAt_idx" ON "Job"("status", "createdAt");
CREATE INDEX "Job_projectId_assetId_createdAt_idx" ON "Job"("projectId", "assetId", "createdAt");
CREATE TABLE "Transcript" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "projectId" TEXT NOT NULL,
  "assetId" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "language" TEXT NOT NULL,
  "languageProbability" REAL NOT NULL,
  "wordCount" INTEGER NOT NULL,
  "payloadJson" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Transcript_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Transcript_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON UPDATE CASCADE,
  CONSTRAINT "Transcript_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Transcript_jobId_key" ON "Transcript"("jobId");
CREATE INDEX "Transcript_projectId_assetId_createdAt_idx" ON "Transcript"("projectId", "assetId", "createdAt");
CREATE TABLE "WorkerState" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "ownerId" TEXT,
  "heartbeatAt" DATETIME,
  "leaseUntil" DATETIME,
  "currentJobId" TEXT
);

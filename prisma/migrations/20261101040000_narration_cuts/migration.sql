ALTER TABLE "Job" ADD COLUMN "inputJson" TEXT;
ALTER TABLE "Job" ADD COLUMN "outputJson" TEXT;
CREATE TABLE "NarrationEdit" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "projectId" TEXT NOT NULL,
  "assetId" TEXT NOT NULL,
  "analysisJobId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "payloadJson" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "NarrationEdit_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "NarrationEdit_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON UPDATE CASCADE,
  CONSTRAINT "NarrationEdit_analysisJobId_fkey" FOREIGN KEY ("analysisJobId") REFERENCES "Job"("id") ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "NarrationEdit_projectId_key" ON "NarrationEdit"("projectId");

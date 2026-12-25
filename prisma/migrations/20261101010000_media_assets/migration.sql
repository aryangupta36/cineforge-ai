CREATE TABLE "Asset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "slotKey" TEXT,
    "originalName" TEXT NOT NULL,
    "relativePath" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "durationUs" BIGINT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "fps" REAL,
    "videoCodec" TEXT,
    "audioCodec" TEXT,
    "sampleRate" INTEGER,
    "channels" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" DATETIME,
    CONSTRAINT "Asset_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Asset_relativePath_key" ON "Asset"("relativePath");
CREATE UNIQUE INDEX "Asset_projectId_slotKey_key" ON "Asset"("projectId", "slotKey");
CREATE INDEX "Asset_projectId_removedAt_createdAt_idx" ON "Asset"("projectId", "removedAt", "createdAt");

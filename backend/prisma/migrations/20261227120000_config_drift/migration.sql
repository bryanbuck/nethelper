-- CreateTable
CREATE TABLE "ConfigBaseline" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "backupId" TEXT,
    "backupAt" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT,
    "acceptedById" TEXT,
    "acceptedByName" TEXT,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replacedAt" TIMESTAMP(3),

    CONSTRAINT "ConfigBaseline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConfigDriftState" (
    "deviceId" TEXT NOT NULL,
    "baselineId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "reason" TEXT,
    "backupId" TEXT NOT NULL,
    "backupAt" TIMESTAMP(3) NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "driftSince" TIMESTAMP(3),
    "linesAdded" INTEGER,
    "linesRemoved" INTEGER,

    CONSTRAINT "ConfigDriftState_pkey" PRIMARY KEY ("deviceId")
);

-- CreateIndex
CREATE INDEX "ConfigBaseline_deviceId_acceptedAt_idx" ON "ConfigBaseline"("deviceId", "acceptedAt");

-- CreateIndex
CREATE INDEX "ConfigBaseline_backupId_idx" ON "ConfigBaseline"("backupId");

-- CreateIndex
CREATE INDEX "ConfigBaseline_acceptedAt_idx" ON "ConfigBaseline"("acceptedAt");

-- AddForeignKey
ALTER TABLE "ConfigBaseline" ADD CONSTRAINT "ConfigBaseline_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfigBaseline" ADD CONSTRAINT "ConfigBaseline_backupId_fkey" FOREIGN KEY ("backupId") REFERENCES "ConfigBackup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfigDriftState" ADD CONSTRAINT "ConfigDriftState_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One current baseline per device (Prisma has no partial indexes, so this is by hand).
CREATE UNIQUE INDEX "ConfigBaseline_current_key" ON "ConfigBaseline"("deviceId") WHERE "replacedAt" IS NULL;

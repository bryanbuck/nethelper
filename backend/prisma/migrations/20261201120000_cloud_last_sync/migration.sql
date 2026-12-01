-- Each integration's last device sync, beside its last status refresh.
ALTER TABLE "CloudStatusCheck" ALTER COLUMN "checkedAt" DROP NOT NULL;
ALTER TABLE "CloudStatusCheck" ADD COLUMN "syncedAt" TIMESTAMP(3),
ADD COLUMN "syncStatus" TEXT,
ADD COLUMN "syncError" TEXT,
ADD COLUMN "syncDevices" INTEGER,
ADD COLUMN "syncSucceededAt" TIMESTAMP(3);

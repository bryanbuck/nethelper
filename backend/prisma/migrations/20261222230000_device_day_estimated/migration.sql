-- Days worked out afterwards from logged status changes, not recorded
-- (services/reports/status-backfill.js).

-- AlterTable
ALTER TABLE "DeviceDay" ADD COLUMN "estimated" BOOLEAN NOT NULL DEFAULT false;

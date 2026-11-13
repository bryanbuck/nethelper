-- Watched devices: non-network devices (printers, IoT, servers, ...) kept as
-- Device rows of type 'endpoint' and monitored by ping only.
-- Hand-written: the new enum value is NOT used inside this transaction, which
-- is all Postgres 12+ requires for in-transaction ADD VALUE.
ALTER TYPE "DeviceType" ADD VALUE 'endpoint';

-- AlterTable
ALTER TABLE "Device" ADD COLUMN "category" TEXT;
ALTER TABLE "Device" ADD COLUMN "alertWhenOffline" BOOLEAN NOT NULL DEFAULT false;

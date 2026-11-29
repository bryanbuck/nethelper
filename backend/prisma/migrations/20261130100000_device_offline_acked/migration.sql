ALTER TABLE "Device" ADD COLUMN "offlineAckedAt" TIMESTAMP(3);

-- Alerts acknowledged before this column existed
UPDATE "Device" SET "offlineAckedAt" = COALESCE(a."acknowledgedAt", NOW())
FROM "Alert" a
WHERE a."deviceId" = "Device"."id" AND a."status" = 'acknowledged'
  AND a."rule" IN ('device.offline', 'device.watched-offline');

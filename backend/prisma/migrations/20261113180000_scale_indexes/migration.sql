-- Indexes measured with EXPLAIN (ANALYZE) on a database with 1M device events
-- and 100k runs, backups and alerts (ROADMAP item 23, batch 2).

-- A device's state lane ("ping.%", "cloud.%"): the last recorded state, the
-- History tab's lanes and watched-device availability walked every event of
-- the device. text_pattern_ops makes LIKE 'prefix%' an index range under any
-- collation. It also serves "deviceId + exact type", and nothing reads events
-- by type alone, so the plain type index goes.
CREATE INDEX "DeviceEvent_deviceId_type_occurredAt_idx" ON "DeviceEvent"("deviceId", "type" text_pattern_ops, "occurredAt");
DROP INDEX "DeviceEvent_type_idx";

-- Fleet-wide "newest first" lists and the daily prunes: each was a full scan
-- and a sort.
CREATE INDEX "Execution_createdAt_idx" ON "Execution"("createdAt");
CREATE INDEX "ConfigBackup_createdAt_idx" ON "ConfigBackup"("createdAt");
CREATE INDEX "Alert_firstSeenAt_idx" ON "Alert"("firstSeenAt");
CREATE INDEX "Alert_resolvedAt_idx" ON "Alert"("resolvedAt");

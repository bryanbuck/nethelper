-- Central gives an alert a new id when it clears, so one alarm could be stored
-- twice: as raised, and again as cleared. Keep the first row (links to it stay
-- valid) with what the newest one says, and drop the copies. The same alarm
-- raised again has another "raisedAt" and is left alone.
CREATE TEMP TABLE "_alarm_copies" AS
SELECT
  "id",
  first_value("id") OVER first_stored AS "keepId",
  row_number() OVER newest AS "fromNewest",
  "externalId", "status", "lastSeenAt", "clearedAt", "clearedReason"
FROM "CloudAlarm"
WHERE "data"->>'key' IS NOT NULL
WINDOW
  first_stored AS (PARTITION BY "integrationId", "type", "raisedAt", "data"->>'key' ORDER BY "createdAt", "id"),
  newest AS (PARTITION BY "integrationId", "type", "raisedAt", "data"->>'key' ORDER BY "lastSeenAt" DESC, "createdAt" DESC, "id");

DELETE FROM "CloudAlarm" a USING "_alarm_copies" c WHERE a."id" = c."id" AND c."id" <> c."keepId";

UPDATE "CloudAlarm" a
SET "externalId" = c."externalId", "status" = c."status", "lastSeenAt" = c."lastSeenAt",
    "clearedAt" = c."clearedAt", "clearedReason" = c."clearedReason"
FROM "_alarm_copies" c
WHERE a."id" = c."keepId" AND c."fromNewest" = 1 AND c."id" <> c."keepId";

DROP TABLE "_alarm_copies";

-- Discovery: where each host's MAC came from, and why a host has none
ALTER TABLE "DiscoveredDevice" ADD COLUMN "macSource" TEXT;
ALTER TABLE "DiscoveredDevice" ADD COLUMN "macMissing" TEXT;

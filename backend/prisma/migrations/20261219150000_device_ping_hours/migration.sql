-- Hourly ping rollups per device (ping-rollup.service.js), the one bounded
-- history NetHelper keeps (MULTI_VENDOR_ROADMAP.md §8l).

-- CreateTable
CREATE TABLE "DevicePingHour" (
    "deviceId" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "checks" INTEGER NOT NULL,
    "answered" INTEGER NOT NULL,
    "offline" INTEGER NOT NULL,
    "rttMin" INTEGER,
    "rttMax" INTEGER,
    "rttSum" INTEGER NOT NULL DEFAULT 0,
    "rttCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DevicePingHour_pkey" PRIMARY KEY ("deviceId","hour")
);

-- CreateIndex
CREATE INDEX "DevicePingHour_hour_idx" ON "DevicePingHour"("hour");

-- AddForeignKey
ALTER TABLE "DevicePingHour" ADD CONSTRAINT "DevicePingHour_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;

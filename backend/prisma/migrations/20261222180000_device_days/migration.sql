-- Seconds in each displayed status per device and day, for Reports
-- (services/reports/status-recorder.service.js), and the report time zone.

-- CreateTable
CREATE TABLE "DeviceDay" (
    "deviceId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "type" "DeviceType" NOT NULL,
    "vendor" "Vendor" NOT NULL,
    "model" TEXT,
    "site" TEXT,
    "online" INTEGER NOT NULL DEFAULT 0,
    "warning" INTEGER NOT NULL DEFAULT 0,
    "offline" INTEGER NOT NULL DEFAULT 0,
    "maintenance" INTEGER NOT NULL DEFAULT 0,
    "outages" INTEGER NOT NULL DEFAULT 0,
    "longestOutage" INTEGER NOT NULL DEFAULT 0,
    "runningOutage" INTEGER NOT NULL DEFAULT 0,
    "lastStatus" "DeviceStatus",

    CONSTRAINT "DeviceDay_pkey" PRIMARY KEY ("deviceId","day")
);

-- CreateTable
CREATE TABLE "ReportConfig" (
    "id" TEXT NOT NULL,
    "timeZone" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReportConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeviceDay_day_idx" ON "DeviceDay"("day");


-- CreateTable
CREATE TABLE "SystemHour" (
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "label" TEXT,
    "count" INTEGER NOT NULL DEFAULT 0,
    "ok" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "limited" INTEGER NOT NULL DEFAULT 0,
    "overruns" INTEGER NOT NULL DEFAULT 0,
    "msMin" INTEGER,
    "msMax" INTEGER,
    "msSum" BIGINT NOT NULL DEFAULT 0,
    "msCount" INTEGER NOT NULL DEFAULT 0,
    "intervalMs" INTEGER,

    CONSTRAINT "SystemHour_pkey" PRIMARY KEY ("kind","key","hour")
);

-- CreateIndex
CREATE INDEX "SystemHour_hour_idx" ON "SystemHour"("hour");

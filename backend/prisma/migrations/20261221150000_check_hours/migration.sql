-- CreateTable
CREATE TABLE "CheckHour" (
    "checkId" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "runs" INTEGER NOT NULL DEFAULT 0,
    "up" INTEGER NOT NULL DEFAULT 0,
    "degraded" INTEGER NOT NULL DEFAULT 0,
    "down" INTEGER NOT NULL DEFAULT 0,
    "latencyMin" INTEGER,
    "latencyMax" INTEGER,
    "latencySum" INTEGER NOT NULL DEFAULT 0,
    "latencyCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CheckHour_pkey" PRIMARY KEY ("checkId","hour")
);

-- CreateIndex
CREATE INDEX "CheckHour_hour_idx" ON "CheckHour"("hour");

-- AddForeignKey
ALTER TABLE "CheckHour" ADD CONSTRAINT "CheckHour_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "ServiceCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;

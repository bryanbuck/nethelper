-- Each finished month's network summary as it was made, for the last 13 months
-- (services/reports/monthly-summary.js).

-- CreateTable
CREATE TABLE "MonthlySummary" (
    "month" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonthlySummary_pkey" PRIMARY KEY ("month")
);

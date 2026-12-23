-- Daily limits per person and per automation, and the share of the budgets kept for automations
ALTER TABLE "AiConfig" ADD COLUMN     "askQuestionsPerDay" INTEGER DEFAULT 20,
ADD COLUMN     "automationRunsPerDay" INTEGER DEFAULT 50,
ADD COLUMN     "automationShare" INTEGER NOT NULL DEFAULT 30;

-- Who spent it: one row per day, model and automation or person ('other' = before this was recorded)
ALTER TABLE "AiUsage" ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'other',
ADD COLUMN     "sourceId" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "runs" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AiUsage" DROP CONSTRAINT "AiUsage_pkey",
ADD CONSTRAINT "AiUsage_pkey" PRIMARY KEY ("day", "model", "source", "sourceId");

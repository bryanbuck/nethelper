-- CreateTable
CREATE TABLE "AiConfig" (
    "id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "provider" TEXT NOT NULL DEFAULT 'anthropic',
    "baseUrl" TEXT,
    "apiKey" TEXT,
    "model" TEXT NOT NULL,
    "fastModel" TEXT,
    "effort" TEXT NOT NULL DEFAULT 'medium',
    "maxOutputTokens" INTEGER NOT NULL DEFAULT 8000,
    "maxContextChars" INTEGER NOT NULL DEFAULT 60000,
    "timeoutSeconds" INTEGER NOT NULL DEFAULT 120,
    "concurrency" INTEGER NOT NULL DEFAULT 1,
    "callsPerHour" INTEGER NOT NULL DEFAULT 30,
    "dailyTokenBudget" INTEGER,
    "monthlyTokenBudget" INTEGER,
    "dataClasses" TEXT[] DEFAULT ARRAY['inventory', 'network']::TEXT[],
    "deviceScope" JSONB,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiUsage" (
    "day" DATE NOT NULL,
    "model" TEXT NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiUsage_pkey" PRIMARY KEY ("day","model")
);


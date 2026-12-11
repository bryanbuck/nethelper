-- ROADMAP item 25 phase 4: User Approval steps pause a run.
ALTER TYPE "ExecutionStatus" ADD VALUE 'waiting' AFTER 'running';

CREATE TABLE "AutomationApproval" (
    "id" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "minRole" TEXT NOT NULL DEFAULT 'operator',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "note" TEXT,
    "state" JSONB NOT NULL,

    CONSTRAINT "AutomationApproval_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AutomationApproval_executionId_nodeId_key" ON "AutomationApproval"("executionId", "nodeId");
CREATE INDEX "AutomationApproval_status_expiresAt_idx" ON "AutomationApproval"("status", "expiresAt");
CREATE INDEX "AutomationApproval_automationId_idx" ON "AutomationApproval"("automationId");

ALTER TABLE "AutomationApproval" ADD CONSTRAINT "AutomationApproval_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "Execution"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationApproval" ADD CONSTRAINT "AutomationApproval_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AutomationApproval" ADD CONSTRAINT "AutomationApproval_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

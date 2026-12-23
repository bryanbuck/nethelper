-- The way out of the network per device (Network Map, topology/beyond.js), and
-- the clouds users draw by hand.

-- AlterTable
ALTER TABLE "DeviceTopologyState" ADD COLUMN     "wan" JSONB,
ADD COLUMN     "wanCollectedAt" TIMESTAMP(3),
ADD COLUMN     "wanError" TEXT,
ADD COLUMN     "wanSource" TEXT;

-- CreateTable
CREATE TABLE "MapCloud" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'other',
    "links" JSONB NOT NULL DEFAULT '[]',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MapCloud_pkey" PRIMARY KEY ("id")
);

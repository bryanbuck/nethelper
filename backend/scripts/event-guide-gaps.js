#!/usr/bin/env node
/**
 * Which cloud alarm types this installation has seen that have no guide of
 * their own in src/constants/event-guides.js, most frequent first, and which
 * family's advice they get instead. Read-only: one query on CloudAlarm.
 *
 * Usage (from backend/): node scripts/event-guide-gaps.js [--all]
 *   --all  also list the types that do have a guide
 */
require('dotenv').config({ quiet: true });
const { PrismaClient } = require('@prisma/client');
const { guideFor } = require('../src/constants/event-guides');

async function main() {
  const prisma = new PrismaClient();
  try {
    const rows = await prisma.cloudAlarm.groupBy({ by: ['provider', 'type', 'name', 'category'], _count: { _all: true } });
    const seen = rows
      .map((r) => ({ ...r, guide: guideFor({ kind: 'cloud-alarm', provider: r.provider, alarmType: r.type, name: r.name, alarmCategory: r.category }) }))
      .sort((a, b) => b._count._all - a._count._all);
    const shown = process.argv.includes('--all') ? seen : seen.filter((r) => r.guide.match !== 'exact');
    const gaps = seen.filter((r) => r.guide.match !== 'exact').length;
    console.log(`${seen.length} alarm types seen, ${gaps} without a guide of their own.`);
    for (const r of shown) {
      const advice = { exact: 'own guide', family: `family "${r.guide.family}"`, general: 'general advice only' }[r.guide.match];
      console.log(`${String(r._count._all).padStart(6)}  ${r.guide.key}  (${r.name})  ${advice}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  await prisma.agentState.deleteMany({
    where: { id: { not: 'pluto' } }
  });
  await prisma.mission.deleteMany({});
  await prisma.idea.deleteMany({});
  console.log('Database cleared except for Pluto');
}

main().catch(console.error);

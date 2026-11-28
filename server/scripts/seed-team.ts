import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function main() {
  const team = [
    {
      id: "pluto",
      name: "Pluto",
      role: "Solutions Architect",
      emoji: "🪐",
      status: "online",
      currentTask: "Orchestrating mission control"
    },
    {
      id: "epsilon",
      name: "Epsilon",
      role: "Principal Software Engineer",
      emoji: "💎",
      status: "online",
      currentTask: "Optimizing dashboard components"
    },
    {
      id: "hercules",
      name: "Hercules",
      role: "SRE",
      emoji: "🛡️",
      status: "online",
      currentTask: "Monitoring agent host health"
    }
  ];

  for (const member of team) {
    await prisma.agentState.upsert({
      where: { id: member.id },
      update: member,
      create: member
    });
  }
  console.log('Team squad seeded!');
  await prisma.$disconnect();
}

main().catch(console.error);

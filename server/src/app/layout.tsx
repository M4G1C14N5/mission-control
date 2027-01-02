import type { Metadata } from "next";
import { connection } from "next/server";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { addMissionAction } from "@/app/missions/actions";
import { RETIRED_AGENTS, collectorTrouble, timeZone, watcherSilentSince } from "@/components/agent-board";
import { NewTaskModal } from "@/components/new-task-modal";
import { RobotDefs } from "@/components/robots";
import { OwnerSignIn } from "@/components/owner-sign-in";
import { TopBar } from "@/components/top-bar";
import { harnessChoices } from "@/lib/agent-harness";
import { loadAgentModels } from "@/lib/agent-model";
import cfg from "@/lib/mc-config";
import { refresh } from "@/lib/settings";
import { prisma } from "@/lib/prisma";

const geist = Geist({ subsets: ["latin"] });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const name = cfg.get("MC_NAME") || "Mission Control";
  return {
    title: name,
    description: "Web dashboard for running and monitoring your OpenClaw AI agents.",
    appleWebApp: { capable: true, title: "MC", statusBarStyle: "default" },
  };
}

const INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("mc-theme");var d=t==="dark"||(!t&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);document.documentElement.dataset.theme=d?"dark":"light";}catch(e){}})();`;

// The bar needs the agents (for New task). Not in a <Suspense> of its own: it is sent again with
// every save, and then about one save in twelve never showed its answer (Next.js 16.2).
async function Bar() {
  await connection();
  await refresh(prisma);
  const now = new Date().getTime();
  const [agents, modelsByAgent, collectors] = await Promise.all([
    prisma.agentState.findMany({ orderBy: { name: "asc" } }).catch(() => []),
    loadAgentModels(prisma).catch(() => ({})),
    prisma.collector.findMany().catch(() => []),
  ]);
  const problems = watcherSilentSince(collectors, now) ? 1 : collectors.filter((c) => collectorTrouble(c, now)).length;
  return (
    <TopBar name={cfg.get("MC_NAME") || undefined} problems={problems}>
      <NewTaskModal
        agents={agents.filter((a) => !RETIRED_AGENTS.has(a.id.toLowerCase())).map((a) => ({ id: a.id, name: a.name, defaultModel: a.defaultModel, harness: a.harness, harnesses: harnessChoices(a) }))}
        modelsByAgent={modelsByAgent}
        action={addMissionAction}
        triggerLabel="New task"
      />
    </TopBar>
  );
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `window.__mcTimeZone=${JSON.stringify(timeZone())};${INIT_SCRIPT}` }} />
      </head>
      <body className={`${geist.className} ${geistMono.variable} bg-bg text-ink flex min-h-dvh flex-col antialiased`}>
        <RobotDefs />
        <Bar />
        <main className="flex min-w-0 flex-1 flex-col">{children}</main>
        <OwnerSignIn />
      </body>
    </html>
  );
}

import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { addMissionAction } from "@/app/missions/actions";
import { RETIRED_AGENTS } from "@/components/agent-board";
import { NewTaskModal } from "@/components/new-task-modal";
import { RobotDefs } from "@/components/robots";
import { TopBar } from "@/components/top-bar";
import { harnessChoices } from "@/lib/agent-harness";
import { loadAgentModels } from "@/lib/agent-model";
import { prisma } from "@/lib/prisma";

const geist = Geist({ subsets: ["latin"] });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

export const metadata: Metadata = {
  title: "OpenClaw Mission Control",
  description: "Web dashboard for running and monitoring your OpenClaw AI agents.",
  appleWebApp: { capable: true, title: "MC", statusBarStyle: "default" },
};

const INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("mc-theme");var d=t==="dark"||(!t&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);document.documentElement.dataset.theme=d?"dark":"light";}catch(e){}})();`;

async function openAlertCount(): Promise<number> {
  const row = await prisma.dataStore.findUnique({ where: { key: "alerts" } });
  const data = (typeof row?.data === "string" ? JSON.parse(row.data) : row?.data) as { incidents?: Record<string, { alertedAt?: unknown } | null> } | null | undefined;
  return Object.values(data?.incidents ?? {}).filter((i) => i && typeof i === "object" && i.alertedAt).length;
}

// The bar needs the agents (for New task) and the open alerts; the page below doesn't wait for it.
async function Bar() {
  await connection();
  const [openAlerts, agents, modelsByAgent] = await Promise.all([
    openAlertCount().catch(() => 0),
    prisma.agentState.findMany({ orderBy: { name: "asc" } }).catch(() => []),
    loadAgentModels(prisma).catch(() => ({})),
  ]);
  return (
    <TopBar openAlerts={openAlerts}>
      <NewTaskModal
        agents={agents.filter((a) => !RETIRED_AGENTS.has(a.id.toLowerCase())).map((a) => ({ id: a.id, name: a.name, defaultModel: a.defaultModel, harness: a.harness, harnesses: harnessChoices(a) }))}
        modelsByAgent={modelsByAgent}
        action={addMissionAction}
        triggerLabel="New task"
      />
    </TopBar>
  );
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: INIT_SCRIPT }} />
      </head>
      <body className={`${geist.className} ${geistMono.variable} bg-bg text-ink flex min-h-dvh flex-col antialiased`}>
        <RobotDefs />
        <Suspense fallback={<TopBar openAlerts={0}>{null}</TopBar>}>
          <Bar />
        </Suspense>
        <main className="flex min-w-0 flex-1 flex-col">{children}</main>
      </body>
    </html>
  );
}

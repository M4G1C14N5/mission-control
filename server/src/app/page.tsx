import { RelativeTime } from "@/components/agent-board";
import { AgentSetupNotice } from "@/components/agent-setup-notice";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Board } from "@/components/board";
import { TaskPanel } from "@/components/task-panel";
import { TaskView } from "@/components/task-view";
import { loadBoard } from "@/lib/board-data";

export const dynamic = "force-dynamic";

// The board. ?task=<id> opens a task beside it, ?ideas=1 unfolds the ideas.
export default async function HomePage({ searchParams }: { searchParams: Promise<{ task?: string; ideas?: string }> }) {
  const { task, ideas } = await searchParams;
  const b = await loadBoard();
  const hasAiAgents = b.all.some((a) => a.harness);
  return (
    <>
      <AutoRefresh interval={5000} />
      {b.silentSince ? (
        <p role="alert" className="bg-you px-4 py-2.5 text-you-ink md:px-6">
          The watcher stopped reporting <RelativeTime date={b.silentSince} nowMs={b.nowMs} />. What you see about agents is from then.
        </p>
      ) : null}
      {hasAiAgents ? null : <div className="px-4 pt-4 md:px-6"><AgentSetupNotice hasAiAgents={false} registered={b.agents.map((a) => a.id)} problems={[]} /></div>}
      <Board agents={b.agents} cards={b.cards} log={b.log} showIdeas={Boolean(ideas)} trouble={b.problems.length} />
      {typeof task === "string" ? <TaskPanel key={task}><TaskView id={task} panel /></TaskPanel> : null}
    </>
  );
}

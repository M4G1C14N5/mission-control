import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { TaskView } from "@/components/task-view";

export const dynamic = "force-dynamic";

// A task on its own page: where links from Discord and from agents go.
export default async function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col py-2 md:py-6">
      <AutoRefresh interval={5000} />
      <Link href="/" className="mx-4 inline-flex min-h-11 w-fit items-center rounded-sm text-ink-2 underline underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent md:mx-6">Back to the board</Link>
      <TaskView id={decodeURIComponent(id)} />
    </div>
  );
}

export default function CalendarPage() {
  return (
    <div className="mx-auto max-w-5xl p-4 md:p-8">
      <header className="mb-6 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          Calendar
        </h1>
        <p className="text-sm text-ink-2 max-w-2xl">
          Scheduled work across all your agents. Wire this to whatever
          scheduling system you prefer (Google Calendar, a cron table, your own
          db model).
        </p>
      </header>
      <div className="rounded-lg border border-dashed border-line bg-panel p-8 text-center text-sm text-ink-3">
        Coming soon. Tell your OpenClaw agent to build this next.
      </div>
    </div>
  );
}

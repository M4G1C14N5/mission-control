"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

// A task or an agent opened from the right, over the page it was chosen on (`back`). The browser's own dialog keeps the focus inside and closes on Esc.
export function SidePanel({ label, back = "/", children }: { label: string; back?: string; children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  useEffect(() => {
    const dialog = box.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={box}
      aria-label={label}
      onClose={() => router.push(back, { scroll: false })}
      onClick={(e) => { if (e.target === e.currentTarget) box.current?.close(); }}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-[38rem] bg-bg text-ink open:animate-[panel-in_0.2s_cubic-bezier(0.2,0.8,0.2,1)] backdrop:bg-black/45"
    >
      <div className="flex h-full flex-col">
        <button type="button" onClick={() => box.current?.close()} className="absolute top-4 right-4 z-10 min-h-11 rounded-lg bg-field px-4 font-semibold hover:bg-field-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent md:right-5">
          Close
        </button>
        {children}
      </div>
    </dialog>
  );
}

// Conversation and Details. Both stay mounted, so something half written survives a look at the other.
export function TaskTabs({ talk, details, messages, startOn }: { talk: ReactNode; details: ReactNode; messages: number; startOn: "talk" | "details" }) {
  const [tab, setTab] = useState(startOn);
  return (
    <>
      <div role="group" aria-label="Show" className="flex gap-6 border-b border-line px-4 md:px-6">
        {([["talk", messages ? `Conversation ${messages}` : "Conversation"], ["details", "Details"]] as const).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)} className={`-mb-px min-h-12 border-b-[3px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${tab === id ? "border-accent font-semibold" : "border-transparent text-ink-2 hover:text-ink"}`}>
            {label}
          </button>
        ))}
      </div>
      <div className={tab === "talk" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>{talk}</div>
      <div className={tab === "details" ? "min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6" : "hidden"}>{details}</div>
    </>
  );
}

// The conversation opens at its end and follows new messages.
export function ScrollToEnd({ on, children }: { on: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [on]);
  return (
    <div ref={box} tabIndex={0} role="region" aria-label="Conversation" className="min-h-0 flex-1 overflow-y-auto px-4 py-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent md:px-6">
      {children}
    </div>
  );
}

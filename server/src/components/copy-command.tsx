"use client";

import { useRef, useState } from "react";

/** A command to run somewhere else, with a Copy button. Works on plain http too, where the clipboard API is off. */
export function CopyCommand({ text, label }: { text: string; label: string }) {
  const code = useRef<HTMLElement>(null);
  const [said, setSaid] = useState("");
  const copy = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      const range = document.createRange();
      range.selectNodeContents(code.current!);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      ok = document.execCommand("copy");
    }
    setSaid(ok ? "Copied" : "Press Ctrl+C");
    setTimeout(() => setSaid(""), 2000);
  };
  return (
    <div className="my-3.5 flex items-center gap-3 rounded-xl bg-log p-3 pl-4.5 text-[#e4f2ec] max-sm:flex-col max-sm:items-stretch max-sm:pl-3">
      <code ref={code} className="min-w-0 flex-1 font-mono text-[0.95rem] leading-relaxed break-all">{text}</code>
      <button type="button" onClick={copy} aria-label={`Copy ${label}`} className="min-h-11 min-w-20 rounded-lg bg-[#34d399] px-4 font-semibold text-[#05261b] hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#34d399]"><span aria-live="polite">{said || "Copy"}</span></button>
    </div>
  );
}

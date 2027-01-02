"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode, useActionState } from "react";
import { signInAction } from "@/app/settings/actions";

// Shows the password prompt; true once signed in, false when closed without. Set while the prompt is on the page.
let ask: (() => Promise<boolean>) | null = null;

/** Run a change. If it needs the password, ask for it and run it again. */
export async function asOwner<T>(run: () => Promise<T>): Promise<T> {
  const res = await run();
  const needed = Boolean(res && (res as { signIn?: boolean }).signIn);
  return needed && ask && (await ask()) ? run() : res;
}

/** The same for an action of useActionState. */
export const withOwner = <S,>(action: (prev: S, form: FormData) => Promise<S>) => (prev: S, form: FormData) => asOwner(() => action(prev, form));

/** A form with only a button, such as Approve. Says what went wrong under it. */
export function OwnerForm({ action, className, children }: { action: (prev: { ok: boolean; message: string } | null, form: FormData) => Promise<{ ok: boolean; message: string } | null>; className?: string; children: ReactNode }) {
  const [state, submit] = useActionState(withOwner(action), null);
  return (
    <form action={submit} className={className}>
      {children}
      <p role="alert" className="mt-1.5 text-sm font-semibold empty:hidden">{state && !state.ok ? state.message : ""}</p>
    </form>
  );
}

/** Once on every page. Opens when a change needs the password; on this browser that is once in 30 days. */
export function OwnerSignIn() {
  const box = useRef<HTMLDialogElement>(null);
  const answer = useRef<((ok: boolean) => void) | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    ask = () => new Promise((resolve) => {
      answer.current?.(false);
      answer.current = resolve;
      setError("");
      setOpen(true);
    });
    return () => { ask = null; };
  }, []);
  // Only on the page while it asks, so a password manager never sees a second password field.
  useEffect(() => { if (open && !box.current?.open) box.current?.showModal(); }, [open]);
  const finish = (ok: boolean) => { const tell = answer.current; answer.current = null; box.current?.close(); setOpen(false); tell?.(ok); };
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    start(async () => {
      const res = await signInAction(null, form).catch(() => null);
      if (res?.ok) finish(true);
      else setError(res?.message ?? "That didn't work. Try again.");
    });
  };
  return (
    <dialog ref={box} aria-labelledby="owner-pw" onClose={() => finish(false)} className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-run px-4.5 py-4.5 text-run-ink backdrop:bg-black/45 md:px-6">
      {open ? (
        <form method="post" onSubmit={submit}>
          <h2 id="owner-pw" className="text-lg font-bold">Is it you?</h2>
          <p id="owner-why" className="mt-0.5">Changes need the settings password. This browser then remembers you for 30 days.</p>
          <input type="password" name="password" required autoFocus aria-label="Password" aria-describedby="owner-why" autoComplete="current-password" className="mt-3 min-h-11 w-full rounded-lg border border-line-strong bg-bg px-3 py-2 text-base text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" />
          <p role="alert" className="mt-2 font-semibold empty:hidden">{error}</p>
          <div className="mt-3 flex gap-2">
            <button type="submit" disabled={pending} className="min-h-11 rounded-lg bg-accent px-4 font-semibold text-panel hover:bg-accent-hover disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">{pending ? "One moment" : "Sign in"}</button>
            <button type="button" onClick={() => finish(false)} className="min-h-11 rounded-lg px-4 font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">Cancel</button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}

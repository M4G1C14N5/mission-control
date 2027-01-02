"use client";

import { useEffect, useOptimistic, useState, type ReactNode, useTransition } from "react";
import { inputClass } from "@/components/agent-settings";
import { useSubmit } from "@/components/use-submit";
import { forgetBoxAction, newPasswordAction, saveLaneAction, saveSettingAction, sendTestAction, signInAction, switchAction, type SettingsState } from "@/app/settings/actions";

const ring = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const save = `min-h-11 flex-none rounded-lg bg-accent px-4 font-semibold text-panel hover:bg-accent-hover disabled:opacity-50 ${ring}`;
const link = `min-h-11 flex-none rounded-md font-semibold underline underline-offset-4 disabled:opacity-50 ${ring}`;
const Said = ({ state }: { state: SettingsState }) => <p role="status" className={`text-sm empty:hidden ${state?.ok ? "text-ink-2" : "text-bad"}`}>{state?.message}</p>;

/** Sign in, or the first time choose the password. */
export function SignIn({ first }: { first: boolean }) {
  const [state, submit, pending] = useSubmit(signInAction);
  return (
    <form method="post" onSubmit={submit} className="mb-7 rounded-2xl bg-run px-4.5 py-4.5 text-run-ink md:px-6">
      <h2 className="text-lg font-bold">{first ? "Choose your password" : "Sign in to change anything"}</h2>
      <p id="pw-why" className="mt-0.5">{first ? "After that, changing settings, approving tasks and everything else you do here needs it. Agents can't act as you without it. Use at least 8 characters." : "Everybody can look. Changes need the settings password, here and on the other pages."}</p>
      <div className="mt-3 flex max-w-md gap-2">
        <input type="password" name="password" required aria-label="Password" aria-describedby="pw-why" autoComplete={first ? "new-password" : "current-password"} className={inputClass} />
        <button type="submit" disabled={pending} className={save}>{pending ? "One moment" : first ? "Save" : "Sign in"}</button>
      </div>
      <p role="alert" className="mt-2 font-semibold empty:hidden">{state?.ok ? "" : state?.message}</p>
    </form>
  );
}

/** On a phone the sections are one row that scrolls: bring the open one into view. */
export function ShowTab({ id }: { id: string }) {
  useEffect(() => document.getElementById(id)?.scrollIntoView({ block: "nearest", inline: "center" }), [id]);
  return null;
}

/** One row: what it is, what it is now, and its controls on the right. */
export function Item({ name, children, side, warn = false }: { name: ReactNode; children?: ReactNode; side?: ReactNode; warn?: boolean }) {
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4.5 gap-y-1 ${warn ? "mb-2.5 rounded-xl bg-you px-4 py-3 text-you-ink" : "border-b border-line py-3"}`}>
      <div className="min-w-0"><b className="font-semibold">{name}</b><div className={`text-[0.95rem] break-words ${warn ? "" : "text-ink-2"}`}>{children}</div></div>
      <div className="flex items-center gap-4">{side}</div>
    </div>
  );
}

export function Switch({ what, name = "", label, on, can }: { what: string; name?: string; label: string; on: boolean; can: boolean }) {
  const [shown, show] = useOptimistic(on);
  const [pending, start] = useTransition();
  const [state, setState] = useState<SettingsState>(null);
  return (
    <span className="flex items-center gap-2">
      <Said state={state} />
      <button
        type="button" role="switch" aria-checked={shown} aria-label={label} disabled={!can || pending}
        onClick={() => start(async () => { show(!shown); const res = await switchAction(what, name, !shown); setState(res?.ok ? null : res); })}
        className={`relative h-11 w-13 flex-none rounded-lg disabled:cursor-not-allowed ${can ? "" : "opacity-50"} ${ring} before:absolute before:inset-x-0 before:inset-y-2 before:rounded-full before:transition-colors ${shown ? "before:bg-accent" : "before:bg-line-strong"}`}
      >
        <span aria-hidden="true" className={`absolute top-[0.69rem] left-[0.19rem] h-5.5 w-5.5 rounded-full bg-white transition-transform ${shown ? "translate-x-6" : ""}`} />
      </button>
    </span>
  );
}

/** A setting with Change. `kind` lane saves a webhook or channel, secret is never shown again. */
export function Edit({ k, name, value, shown, hint, kind = "text", can, side, clear }: { k: string; name: string; value: string; shown: ReactNode; hint?: string; kind?: "text" | "secret" | "lane" | "number" | "zone"; can: boolean; side?: ReactNode; clear?: string }) {
  const [open, setOpen] = useState(false);
  const [state, submit, pending] = useSubmit(kind === "lane" ? saveLaneAction : saveSettingAction, () => setOpen(false));
  const id = `set-${k}`;
  return (
    <div className="border-b border-line py-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4.5">
        <div className="min-w-0"><b className="font-semibold">{name}</b><div className="text-[0.95rem] break-words text-ink-2">{shown}</div></div>
        <div className="flex flex-wrap items-center justify-end gap-x-4">
          {side}
          {can ? <button type="button" aria-expanded={open} aria-controls={id} aria-label={`${open ? "Cancel" : "Change"} ${name}`} onClick={() => setOpen(!open)} className={link}>{open ? "Cancel" : "Change"}</button> : null}
        </div>
      </div>
      {open ? (
        <form id={id} method="post" onSubmit={submit} className="pt-2">
          <input type="hidden" name="key" value={k} />
          <div className="flex max-w-xl gap-2">
            <input
              name="value" aria-label={name} aria-describedby={hint ? `${id}-hint` : undefined} autoFocus autoComplete={kind === "secret" ? "new-password" : "off"} spellCheck={false}
              type={kind === "secret" ? "password" : "text"} inputMode={kind === "number" ? "numeric" : undefined} list={kind === "zone" ? "zones" : undefined}
              defaultValue={value} className={inputClass}
            />
            {kind === "zone" ? <datalist id="zones">{Intl.supportedValuesOf("timeZone").map((z) => <option key={z} value={z} />)}</datalist> : null}
            <button type="submit" disabled={pending} className={save}>{pending ? "Saving" : "Save"}</button>
          </div>
          {hint ? <p id={`${id}-hint`} className="mt-1.5 max-w-xl text-sm text-ink-2">{hint} {clear}</p> : clear ? <p className="mt-1.5 text-sm text-ink-2">{clear}</p> : null}
        </form>
      ) : null}
      <Said state={state} />
    </div>
  );
}

export function Press({ act, name, label, children }: { act: "test" | "forget"; name: string; label: string; children: ReactNode }) {
  const [pending, start] = useTransition();
  const [state, setState] = useState<SettingsState>(null);
  return (
    <span className="flex flex-wrap items-center justify-end gap-x-3">
      <Said state={state} />
      <button type="button" aria-label={label} disabled={pending} onClick={() => start(async () => setState(await (act === "test" ? sendTestAction(name) : forgetBoxAction(name))))} className={link}>{pending ? "One moment" : children}</button>
    </span>
  );
}

export function NewPassword() {
  const [state, submit, pending] = useSubmit(newPasswordAction);
  return (
    <details className="border-b border-line py-1.5">
      <summary className={`flex min-h-11 cursor-pointer items-center font-semibold ${ring}`}>Change the settings password</summary>
      <form method="post" onSubmit={submit} className="flex max-w-xl flex-wrap items-end gap-2 pb-3">
        <label className="min-w-40 flex-1 text-sm">Now<input type="password" name="old" required autoComplete="current-password" className={inputClass} /></label>
        <label className="min-w-40 flex-1 text-sm">New<input type="password" name="password" required minLength={8} autoComplete="new-password" className={inputClass} /></label>
        <button type="submit" disabled={pending} className={save}>{pending ? "Saving" : "Save"}</button>
      </form>
      <Said state={state} />
    </details>
  );
}

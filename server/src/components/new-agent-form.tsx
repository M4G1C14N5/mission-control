"use client";

import { useActionState, useState, startTransition, type FormEvent } from "react";
import { withOwner } from "@/components/owner-sign-in";
import { addAgentAction, type AddAgentState } from "@/app/agents/actions";
import { inputClass } from "@/components/agent-settings";
import { AgentPicture } from "@/components/robots";
import type { Picture } from "@/lib/board";
import type { HarnessChoice } from "@/lib/new-agent";

const ring = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

// Name, picture and what it runs on. The rest has defaults and can be changed on the agent later.
export function NewAgentForm({ pictures, picture: first, harnesses, hosts, setup = false }: { pictures: readonly Picture[]; picture: Picture; harnesses: HarnessChoice[]; hosts: string[]; setup?: boolean }) {
  const [state, action, pending] = useActionState<AddAgentState, FormData>(withOwner(addAgentAction), null);
  const [name, setName] = useState("");
  const [picture, setPicture] = useState(first);
  const [harness, setHarness] = useState(harnesses.find((h) => h.state === "Works here")?.id ?? harnesses[0].id);
  const own = harness !== "antigravity" && harness !== "openclaw";
  // Not <form action>: that empties the fields when the answer is an error.
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const data = new FormData(e.currentTarget); startTransition(() => action(data)); };
  return (
    <div className={setup ? "" : "grid gap-x-10 gap-y-5 md:grid-cols-[14rem_minmax(0,35rem)]"}>
      {setup ? null : (
        <div className="flex items-center gap-4 md:block">
          <AgentPicture picture={picture} name={name || "New agent"} className="w-20 md:w-full" />
          <div className="min-w-0 md:mt-3">
            <p className="text-xl font-bold break-words">{name || "New agent"}</p>
            <p className="text-ink-2">{harnesses.find((h) => h.id === harness)?.label}</p>
          </div>
        </div>
      )}
      <form onSubmit={submit} className="space-y-5">
        {setup ? <input type="hidden" name="setup" value="1" /> : null}
        <label className="block"><span className="mb-1.5 block font-semibold">Name</span><input name="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="Nova" autoComplete="off" className={inputClass} /></label>
        <label className="block"><span className="mb-1.5 block font-semibold">What it does</span><input name="role" maxLength={200} placeholder="Writes and checks the docs" autoComplete="off" className={inputClass} /></label>
        <fieldset>
          <legend className="mb-1.5 font-semibold">Picture</legend>
          <div className="flex flex-wrap gap-2.5">
            {pictures.map((p) => (
              <label key={p} className="relative cursor-pointer rounded-xl has-focus-visible:outline-2 has-focus-visible:outline-offset-4 has-focus-visible:outline-accent">
                <input type="radio" name="picture" value={p} checked={p === picture} onChange={() => setPicture(p)} aria-label={p[0].toUpperCase() + p.slice(1)} className="peer absolute inset-0 opacity-0" />
                <AgentPicture picture={p} className="w-13 peer-checked:outline-3 peer-checked:outline-offset-2 peer-checked:outline-accent" />
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1.5 font-semibold">Runs on</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {harnesses.map((h) => (
              <label key={h.id} className="cursor-pointer rounded-xl bg-field px-3.5 py-2.5 hover:bg-field-hover has-checked:bg-done has-checked:outline-2 has-checked:outline-accent has-focus-visible:outline-3">
                <input type="radio" name="harness" value={h.id} checked={h.id === harness} onChange={() => setHarness(h.id)} className="sr-only" />
                <span className="block font-semibold">{h.label}</span>
                <span className="block text-sm text-ink-2">{h.state}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {harness === "custom" ? <label className="block"><span className="mb-1.5 block font-semibold">Command</span><input name="command" maxLength={1000} placeholder="my-agent --task {brief}" autoComplete="off" className={`${inputClass} font-mono`} /><span className="mt-1.5 block text-sm text-ink-2">{"{brief}"} becomes the task.</span></label> : null}
        {harness === "openclaw" ? <label className="block"><span className="mb-1.5 block font-semibold">Session</span><input name="session" maxLength={200} autoComplete="off" className={`${inputClass} font-mono`} /><span className="mt-1.5 block text-sm text-ink-2">The OpenClaw session it answers in. Empty means its main one.</span></label> : null}
        <details>
          <summary className={`min-h-11 cursor-pointer py-2 font-semibold ${ring}`}>Where it runs</summary>
          <div className="space-y-4 pt-2">
            <label className="block"><span className="mb-1.5 block font-semibold">Box</span>
              <select name="host" className={inputClass}><option value="">Any</option>{hosts.map((h) => <option key={h} value={h}>{h}</option>)}</select>
            </label>
            {harness === "openclaw" ? null : <label className="block"><span className="mb-1.5 block font-semibold">Folder</span><input name="workdir" placeholder="/srv/shop" autoComplete="off" className={`${inputClass} font-mono`} /><span className="mt-1.5 block text-sm text-ink-2">Empty means its home folder.</span></label>}
            {own ? <label className="block"><span className="mb-1.5 block font-semibold">User</span><input name="unixUser" autoComplete="off" className={`${inputClass} font-mono`} /><span className="mt-1.5 block text-sm text-ink-2">The Linux user it runs as. Empty means the same as the watcher.</span></label> : null}
          </div>
        </details>
        <div>
          <button type="submit" disabled={pending} className={`min-h-11 rounded-lg bg-accent px-5 font-semibold text-panel hover:bg-accent-hover disabled:opacity-50 ${ring}`}>{pending ? "Adding" : `Add ${name || "agent"}`}</button>
          <p role="alert" className="mt-2 text-bad">{state?.message}</p>
        </div>
      </form>
    </div>
  );
}

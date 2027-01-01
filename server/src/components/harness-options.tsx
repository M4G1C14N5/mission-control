import type { HarnessChoice } from "@/lib/agent-harness";

// The harness choice on the add and edit forms. "" is the agent's default.
export function HarnessOptions({ choices, value }: { choices: HarnessChoice[]; value: string }) {
  return (
    <>
      {choices.map((c) => (
        <option key={c.harness} value={c.isDefault ? "" : c.harness}>
          {c.isDefault ? `${c.label} (default)` : c.label}
        </option>
      ))}
      {value && !choices.some((c) => c.harness === value) ? <option value={value}>{value} (no longer allowed)</option> : null}
    </>
  );
}

const pick = (choices: HarnessChoice[], value: string) => choices.find((c) => (value ? c.harness === value : c.isDefault));

export const modelListKey = (choices: HarnessChoice[], value: string) => pick(choices, value)?.key ?? "";

export function harnessHelp(choices: HarnessChoice[], value: string): string {
  const c = pick(choices, value);
  if (!c) return "Choose one this agent may use.";
  return c.asks ? "This one asks you each time. Choosing it here counts as your OK." : "Starts on its own.";
}

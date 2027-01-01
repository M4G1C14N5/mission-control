import type { Tone } from "@/lib/board";

// How an agent's state is written: yellow waits for the owner, blue works, red has a problem.
export const TONES: Record<Tone, string> = {
  you: "w-fit rounded-md bg-you px-1.5 py-px text-you-ink",
  run: "w-fit rounded-md bg-run px-1.5 py-px text-run-ink",
  bad: "text-bad",
  "": "text-ink-2",
};

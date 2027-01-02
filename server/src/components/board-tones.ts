import type { Tone } from "@/lib/board";

// An agent's state is one word in one colour: blue works, green is ready, red is offline, yellow has stalled.
const word = "inline-block w-fit rounded-md px-1.5 text-sm leading-normal font-medium";
export const TONES: Record<Tone, string> = {
  run: `${word} bg-run text-run-ink`,
  ok: `${word} bg-ready text-ready-ink`,
  off: `${word} bg-off text-off-ink`,
  you: `${word} bg-you text-you-ink`,
};

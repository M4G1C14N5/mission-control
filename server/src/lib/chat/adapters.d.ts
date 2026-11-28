/**
 * Adapter interfaces for the Claude <-> Pluto relay.
 * Implementations live in adapters.js (mock + real stubs).
 */

/** Talks to Claude. The real version runs the `claude` CLI; no API key. */
export interface ClaudeAdapter {
  /** Begin a new Claude session for a task. */
  start(task: string): Promise<{ sessionId: string; reply: string }>;
  /** Continue an existing Claude session with a follow-up message. */
  resume(sessionId: string, message: string): Promise<{ reply: string }>;
}

/** Talks to Pluto (an OpenClaw agent). */
export interface PlutoAdapter {
  /** Send a message to Pluto and wait for its reply. */
  send(message: string): Promise<{ reply: string }>;
}

export type AdapterMode = "mock" | "real";

export interface AdapterPair {
  claude: ClaudeAdapter;
  pluto: PlutoAdapter;
  mode: AdapterMode;
}

/**Build a fresh adapter pair for one relay run, chosen by CHAT_ADAPTERS. */
export function createAdapters(opts?: { peerName?: string }): AdapterPair;

export function createMockClaude(opts?: { peerName?: string }): ClaudeAdapter;
export function createMockPluto(): PlutoAdapter;
export function createRealClaude(): ClaudeAdapter;
export function createRealPluto(): PlutoAdapter;

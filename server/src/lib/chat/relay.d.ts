import type { PrismaClient } from "@prisma/client";

export const MAX_ROUNDS: number;
export const DONE_MARKER: string;

export type ChatRow = Awaited<ReturnType<PrismaClient["chat"]["create"]>>;
export type MessageRow = Awaited<ReturnType<PrismaClient["message"]["create"]>>;

export type RelayEvent =
  | { type: "status"; status: string; error?: string }
  | { type: "message"; message: MessageRow };

export type RelayStatus = "done" | "needs_input" | "stopped" | "error" | "running";

/** Create a new chat seeded with the operator's task (round 1). */
export function createChat(
  prisma: PrismaClient,
  input: { task: string; title?: string },
): Promise<ChatRow>;

/** Append an operator message to an existing chat; returns the seeded round. */
export function postOperatorMessage(
  prisma: PrismaClient,
  chatId: string,
  content: string,
): Promise<{ chat: ChatRow; round: number }>;

/** Stop a chat immediately (DB + in-process signal). */
export function stopChat(prisma: PrismaClient, chatId: string): Promise<ChatRow>;

/** Run the relay loop to a terminal state. */
export function runRelay(
  prisma: PrismaClient,
  chatId: string,
  opts?: { onEvent?: (evt: RelayEvent) => void },
): Promise<RelayStatus>;

/** True if a loop for this chat is running in the current process. */
export function isRunning(chatId: string): boolean;

/** Signal an in-process loop for this chat to stop. */
export function requestStop(chatId: string): void;

"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { createChat, postOperatorMessage, runRelay, stopChat, isRunning } from "@/lib/chat/relay";

/**
 * Server actions are the ONLY way to start/continue/stop a chat from the web.
 * They run in the Next.js server process. There is deliberately no /api route
 * for this, so no agent (which would only hold INTERNAL_API_SECRET) can
 * trigger a Claude relay over HTTP. Only the operator, via the dashboard UI,
 * reaches these.
 *
 * The relay loop is long-running (delays + up to 5 rounds), so we kick it off
 * in the background with `void` and let the UI poll (AutoRefresh) for updates.
 * This assumes a long-lived `next start` server, which is how this app runs.
 */

function runInBackground(chatId: string) {
  void runRelay(prisma, chatId).catch((err) => {
    console.error("[chat] background relay failed:", err);
  });
}

export async function startChatAction(formData: FormData) {
  const task = String(formData.get("task") || "").trim();
  const title = String(formData.get("title") || "").trim();
  if (!task) return;

  const chat = await createChat(prisma, { task, title: title || undefined });
  runInBackground(chat.id);

  revalidatePath("/chat");
  redirect(`/chat?c=${chat.id}`);
}

export async function continueChatAction(formData: FormData) {
  const chatId = String(formData.get("chatId") || "").trim();
  const content = String(formData.get("content") || "").trim();
  if (!chatId || !content) return;

  // Posting into a paused/finished chat restarts the loop with a fresh cap.
  // If a loop is already running, ignore (the UI hides the input in that case).
  if (isRunning(chatId)) {
    revalidatePath("/chat");
    return;
  }

  await postOperatorMessage(prisma, chatId, content);
  runInBackground(chatId);

  revalidatePath("/chat");
}

export async function stopChatAction(formData: FormData) {
  const chatId = String(formData.get("chatId") || "").trim();
  if (!chatId) return;

  await stopChat(prisma, chatId);
  revalidatePath("/chat");
}

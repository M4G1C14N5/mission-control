"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { notifyLane } from "@/lib/lane-notify";
import { COLLECTORS_FIXED, SESSION_COOKIE } from "@/lib/settings-page";
import { LANES, changePassword, checkPassword, choosePassword, hasPassword, newSession, saveSettings, toggleIn, validSession } from "@/lib/settings";

export type SettingsState = { ok: boolean; message: string } | null;
const said = (ok: boolean, message: string) => ({ ok, message });
const failed = (what: string, error: unknown): SettingsState => {
  console.error(`[settings] ${what}:`, error);
  return said(false, "That didn't work. Try again.");
};

const signedIn = async () => validSession(prisma, (await cookies()).get(SESSION_COOKIE)?.value);
const SIGN_IN = said(false, "Sign in first.");

async function startSession() {
  const session = await newSession(prisma);
  if (!session) return;
  const https = ((await headers()).get("x-forwarded-proto") ?? "").split(",")[0].trim() === "https";
  (await cookies()).set(SESSION_COOKIE, session.value, { httpOnly: true, sameSite: "strict", secure: https, maxAge: session.maxAge, path: "/" });
}

// The first time this chooses the password, later it asks for it.
export async function signInAction(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const password = String(form.get("password") || "");
  try {
    const res = (await hasPassword(prisma)) ? await checkPassword(prisma, password) : await choosePassword(prisma, password);
    if (res.error) return said(false, res.error);
    await startSession();
  } catch (error) { return failed("could not sign in", error); }
  revalidatePath("/settings");
  return said(true, "");
}

export async function signOutAction(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
  revalidatePath("/settings");
}

export async function newPasswordAction(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    if (!(await signedIn())) return SIGN_IN;
    const check = await checkPassword(prisma, String(form.get("old") || ""));
    if (check.error) return said(false, check.error);
    const res = await changePassword(prisma, String(form.get("password") || ""));
    if (res.error) return said(false, res.error);
    await startSession();
    return said(true, "Saved. Everybody else has to sign in again.");
  } catch (error) { return failed("could not change the password", error); }
}

// Save one setting. An empty field forgets it, so the .env file counts again.
export async function saveSettingAction(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const key = String(form.get("key") || "");
  const value = String(form.get("value") || "").trim();
  try {
    if (!(await signedIn())) return SIGN_IN;
    const res = await saveSettings(prisma, { [key]: value || null });
    if (res.error) return said(false, res.error);
  } catch (error) { return failed("could not save", error); }
  revalidatePath("/", "layout");
  return said(true, value ? "Saved." : "Cleared.");
}

// Where a lane posts: a webhook address, or a channel the bot posts in. One takes the place of the other.
export async function saveLaneAction(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const lane = String(form.get("key") || "");
  const value = String(form.get("value") || "").trim();
  if (!LANES.includes(lane)) return said(false, "That can't be changed here.");
  const hook = `DISCORD_WEBHOOK_${lane.toUpperCase()}`;
  const channel = `DISCORD_CHANNEL_${lane.toUpperCase()}`;
  try {
    if (!(await signedIn())) return SIGN_IN;
    const res = await saveSettings(prisma, !value ? { [hook]: null, [channel]: null } : /^https:/.test(value) ? { [hook]: value } : { [hook]: "", [channel]: value });
    if (res.error) return said(false, res.error);
  } catch (error) { return failed("could not save", error); }
  revalidatePath("/settings");
  return said(true, value ? "Saved. Send a test to be sure." : "Cleared.");
}

const SWITCHES = ["MC_STARTS_PAUSED", "MC_REACTIONS_OFF"];
export async function switchAction(what: string, name: string, on: boolean): Promise<SettingsState> {
  try {
    if (!(await signedIn())) return SIGN_IN;
    // Every one of them is stored as what is off.
    const res = SWITCHES.includes(what) ? await saveSettings(prisma, { [what]: on ? null : "1" })
      : what === "MC_LANES_OFF" && LANES.includes(name) ? await toggleIn(prisma, what, name, !on)
      : what === "MC_COLLECTORS_OFF" && !COLLECTORS_FIXED.includes(name) ? await toggleIn(prisma, what, name, !on)
      : { error: "That can't be changed here." };
    if (res.error) return said(false, res.error);
  } catch (error) { return failed("could not save", error); }
  revalidatePath("/", "layout");
  return said(true, "");
}

export async function sendTestAction(lane: string): Promise<SettingsState> {
  try {
    if (!(await signedIn())) return SIGN_IN;
    if (!LANES.includes(lane)) return said(false, "There is no such channel.");
    const res = await notifyLane(lane, { title: "Test", description: "This is a test from the Settings page. It works.", severity: "success" });
    if (res?.ok) return said(true, "Sent. Look in Discord.");
    return said(false, res?.skipped ? `Not sent: ${res.error === "no-webhook-no-token" ? "no webhook or bot token is set" : res.error}.` : `Discord refused it (${res?.error || "no answer"}).`);
  } catch (error) { return failed("could not send a test", error); }
}

export async function forgetBoxAction(host: string): Promise<SettingsState> {
  try {
    if (!(await signedIn())) return SIGN_IN;
    await prisma.dataStore.deleteMany({ where: { key: `box:${host}` } });
  } catch (error) { return failed("could not forget the box", error); }
  revalidatePath("/settings");
  return said(true, "");
}

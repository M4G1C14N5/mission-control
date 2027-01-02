import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { hasPassword, validSession } from "@/lib/settings";
import { SESSION_COOKIE } from "@/lib/settings-page";

export type NeedsSignIn = { ok: false; message: string; signIn: true };
export const SIGN_IN: NeedsSignIn = { ok: false, message: "Not done. This needs the settings password.", signIn: true };

export const signedIn = async () => validSession(prisma, (await cookies()).get(SESSION_COOKIE)?.value);

/** Everything the dashboard changes counts as the owner's. Once there is a password, the browser must be signed in. */
export const mustSignIn = async (): Promise<NeedsSignIn | null> => ((await hasPassword(prisma)) && !(await signedIn()) ? SIGN_IN : null);

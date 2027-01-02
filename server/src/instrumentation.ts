// Before the first request: what was saved on the Settings page.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.DATABASE_URL) return;
  const [{ prisma }, { refresh }] = await Promise.all([import("@/lib/prisma"), import("@/lib/settings")]);
  await refresh(prisma);
}

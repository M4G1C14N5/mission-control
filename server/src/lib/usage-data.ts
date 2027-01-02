import { prisma } from "@/lib/prisma";
import { summarizeUsage, type UsageSummary } from "@/lib/usage-summary";

// Limits (DataStore `usage-limits`, written by the watcher) + the last 8 days of
// UsageHourly, summarized per subscription (src/lib/usage-summary.js).
export async function loadUsageSummary(now = Date.now(), timeZone?: string): Promise<UsageSummary> {
  const since = new Date(now - 8 * 24 * 3600 * 1000);
  const [rows, store] = await Promise.all([
    prisma.usageHourly.findMany({
      where: { hour: { gte: since } },
      select: { provider: true, model: true, hour: true, calls: true, tokensIn: true, tokensOut: true, cacheRead: true, costUsd: true },
    }),
    prisma.dataStore.findUnique({ where: { key: "usage-limits" } }),
  ]);
  const record = (store?.data ?? null) as Parameters<typeof summarizeUsage>[1];
  return summarizeUsage(rows, record, { now, timeZone, env: process.env });
}

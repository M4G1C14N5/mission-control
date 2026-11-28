import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

// Bearer INTERNAL_API_SECRET, compared in constant time.
export function checkInternalAuth(req: NextRequest): boolean {
  const secret = process.env.INTERNAL_API_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") || "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

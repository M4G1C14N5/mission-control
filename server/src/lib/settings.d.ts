import type { PrismaClient } from "@prisma/client";

type Result = { ok: true; error?: undefined } | { error: string; ok?: undefined };
export const KEYS: Record<string, { secret?: boolean }>;
export const LANES: string[];
export function readSettings(prisma: PrismaClient): Promise<Record<string, string>>;
export function refresh(prisma: PrismaClient, opts?: { force?: boolean }): Promise<void>;
export function saveSettings(prisma: PrismaClient, changes: Record<string, string | null>): Promise<Result>;
export function toggleIn(prisma: PrismaClient, key: string, name: string, listed: boolean): Promise<Result>;
export function hasPassword(prisma: PrismaClient): Promise<boolean>;
export function choosePassword(prisma: PrismaClient, password: string): Promise<Result>;
export function checkPassword(prisma: PrismaClient, password: string): Promise<Result>;
export function changePassword(prisma: PrismaClient, password: string): Promise<Result>;
export function newSession(prisma: PrismaClient): Promise<{ value: string; maxAge: number } | null>;
export function validSession(prisma: PrismaClient, value: string | undefined): Promise<boolean>;

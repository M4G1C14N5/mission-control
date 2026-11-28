export function agentDir(): string;
export function agentFile(name: string): { file: string; size: number } | null;
export function binaries(): string[];
export function installCommand(input: { url: string; secret: string; owner?: string | null }): string;
export function banner(env?: Record<string, string | undefined>): string;
export function shq(value: string): string;
export function showSecret(env?: Record<string, string | undefined>): boolean;

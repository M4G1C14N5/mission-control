// What the app uses of mc-config.js.
declare const cfg: {
  get(key: string, fallback?: string): string;
  where(key: string): string | null;
  list(key: string, fallback?: string[]): string[];
};
export = cfg;

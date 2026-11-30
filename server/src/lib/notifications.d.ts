export type TextSegment =
  | { type: "text"; value: string }
  | { type: "link"; href: string; label: string };

export const MAX_NOTIFICATION_LEN: number;
export const MAX_MISSION_RESULT_LEN: number;

export function redactNotificationText(value: unknown, maxLen?: number): string;
export function formatNotificationText(title: string | null | undefined, message: string | null | undefined): string;
export function appendMissionResult(existing: string | null | undefined, entry: string | null | undefined, maxLen?: number): string;
export function splitTextWithLinks(text: string | null | undefined): TextSegment[];

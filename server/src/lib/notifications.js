/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: shared by mc-api.js, Next.js components, and node --test */
"use strict";

const MAX_NOTIFICATION_LEN = 4000;
const MAX_MISSION_RESULT_LEN = 20000;

// Secret patterns to redact before saving notification text to the database.
// Unlike watcher/lib/redact.js, we intentionally do NOT redact generic 40+ char
// path/slug tokens so GitHub PR links and URLs stay intact.
const SECRET_PATTERNS = [
  [/\bsk-[A-Za-z0-9_-]{12,}/g, "sk-[redacted]"],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[github-token]"],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, "[google-key]"],
  [/\bya29\.[0-9A-Za-z_.-]{20,}/g, "[google-token]"],
  [/\bxox[abposr]-[0-9A-Za-z-]{10,}/g, "[slack-token]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[jwt]"],
  [/\b(Bearer|Basic|Bot)\s+[A-Za-z0-9._~+/=-]{12,}/gi, "$1 [redacted]"],
  [/((?:api[_-]?key|token|secret|password|passwd|authorization|session)["']?\s*[:=]\s*["']?)[^\s"',;&]{6,}/gi, "$1[redacted]"],
  [/(\w+:\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1[redacted]@"],
];

function redactNotificationText(value, maxLen = MAX_NOTIFICATION_LEN) {
  if (value === null || value === undefined) return "";
  let s = String(value).replace(/\r\n?/g, "\n");
  for (const [re, rep] of SECRET_PATTERNS) {
    s = s.replace(re, rep);
  }
  s = s.trim();
  if (s.length > maxLen) {
    s = `${s.slice(0, maxLen - 1)}\u2026`;
  }
  return s;
}

function formatNotificationText(title, message) {
  const cleanTitle = redactNotificationText(title || "", 300).replace(/\n+/g, " ").trim();
  const cleanMessage = redactNotificationText(message || "", MAX_NOTIFICATION_LEN);
  if (!cleanTitle) return cleanMessage;
  if (!cleanMessage) return cleanTitle;
  const combined = `${cleanTitle}\n${cleanMessage}`;
  return combined.length > MAX_NOTIFICATION_LEN
    ? `${combined.slice(0, MAX_NOTIFICATION_LEN - 1)}\u2026`
    : combined;
}

function appendMissionResult(existing, entry, maxLen = MAX_MISSION_RESULT_LEN) {
  const prev = typeof existing === "string" ? existing.trim() : "";
  const next = typeof entry === "string" ? entry.trim() : "";
  if (!next) return prev;
  const combined = prev ? `${prev}\n\n${next}` : next;
  if (combined.length <= maxLen) return combined;
  return `\u2026${combined.slice(combined.length - (maxLen - 1))}`;
}

const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const CLOSING_PAIRS = { ")": "(", "]": "[", "}": "{" };

function trimTrailingUrlPunctuation(raw) {
  let url = raw;
  let trailing = "";
  while (url.length > 0) {
    const punct = TRAILING_PUNCT_RE.exec(url);
    if (punct) {
      trailing = punct[0] + trailing;
      url = url.slice(0, -punct[0].length);
      continue;
    }
    const last = url[url.length - 1];
    const opener = CLOSING_PAIRS[last];
    if (opener) {
      let opens = 0;
      let closes = 0;
      for (let i = 0; i < url.length; i++) {
        if (url[i] === opener) opens += 1;
        else if (url[i] === last) closes += 1;
      }
      if (closes > opens) {
        trailing = last + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return { url, trailing };
}

/**
 * Split plain text into text and safe http/https link segments.
 */
function splitTextWithLinks(text) {
  const input = String(text ?? "");
  if (!input) return [];
  const out = [];
  let lastIndex = 0;
  URL_RE.lastIndex = 0;
  let match;
  while ((match = URL_RE.exec(input)) !== null) {
    const start = match.index;
    if (start > lastIndex) {
      out.push({ type: "text", value: input.slice(lastIndex, start) });
    }
    const raw = match[0];
    const { url, trailing } = trimTrailingUrlPunctuation(raw);
    if (url && /^https?:\/\/[^/\s]+/i.test(url)) {
      out.push({ type: "link", href: url, label: url });
      if (trailing) out.push({ type: "text", value: trailing });
    } else {
      out.push({ type: "text", value: raw });
    }
    lastIndex = start + raw.length;
  }
  if (lastIndex < input.length) {
    out.push({ type: "text", value: input.slice(lastIndex) });
  }
  return out;
}

module.exports = {
  MAX_NOTIFICATION_LEN,
  MAX_MISSION_RESULT_LEN,
  redactNotificationText,
  formatNotificationText,
  appendMissionResult,
  splitTextWithLinks,
};

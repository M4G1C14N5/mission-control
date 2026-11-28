'use strict';
// Redaction for anything a collector stores (docs/WATCHER_CONTRACT.md, "Rules for writers").
// Collectors only ever store short summaries, but tool titles, error messages and
// log lines can still carry credentials, so every string passes through here.

const PATTERNS = [
  // Provider and platform keys
  [/\bsk-[A-Za-z0-9_-]{12,}/g, 'sk-[redacted]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '[github-token]'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '[google-key]'],
  [/\bya29\.[0-9A-Za-z_.-]{20,}/g, '[google-token]'],
  [/\bxox[abposr]-[0-9A-Za-z-]{10,}/g, '[slack-token]'],
  // JWTs
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[jwt]'],
  // Authorization headers and key=value style secrets
  [/\b(Bearer|Basic|Bot)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [redacted]'],
  [/((?:api[_-]?key|token|secret|password|passwd|authorization|session)["']?\s*[:=]\s*["']?)[^\s"',;&]{6,}/gi, '$1[redacted]'],
  // URLs with credentials
  [/(\w+:\/\/)[^\/\s:@]+:[^\/\s@]+@/g, '$1[redacted]@'],
  // Long high-entropy strings (40+ chars of base64/hex-ish without spaces)
  [/\b[A-Za-z0-9_+/=-]{40,}\b/g, '[long-string]'],
];

const MAX_LEN = 200;

function redact(value, maxLen = MAX_LEN) {
  if (value === null || value === undefined) return value;
  let s = String(value);
  for (const [re, rep] of PATTERNS) s = s.replace(re, rep);
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > maxLen) s = s.slice(0, maxLen - 1) + '…';
  return s;
}

module.exports = { redact, MAX_LEN };

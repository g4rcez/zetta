// A line of an update's log on its way off the host. The log file stays as it is (it belongs to root on that machine); what travels to the
// server and onto a page is this line with anything that looks like a credential taken out. Every new log line that may hold a secret
// needs a pattern here.

const MASK = "***";

/** `NAME=value` where the name says it is a secret. The value is one word, or quoted. */
const ASSIGNMENT =
  /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD)[A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S*)/gi;

const PATTERNS: [RegExp, string][] = [
  // `Authorization: Bearer x` and a bare `Bearer x`.
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${MASK}`],
  // `postgres://user:password@host`: the password only.
  [/\b(postgres(?:ql)?:\/\/[^:\s/@]+:)[^@\s]+@/gi, `$1${MASK}@`],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, `sk-${MASK}`],
  [/\bghp_[A-Za-z0-9]{8,}/g, `ghp_${MASK}`],
  [/\bgithub_pat_[A-Za-z0-9_]{8,}/g, `github_pat_${MASK}`],
  [/\bxox[abp]-[A-Za-z0-9-]{8,}/g, `xox-${MASK}`],
  [/\bAKIA[0-9A-Z]{16,}/g, `AKIA${MASK}`],
];

export function redactLogLine(line: string): string {
  let out = line.replace(ASSIGNMENT, `$1=${MASK}`);
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

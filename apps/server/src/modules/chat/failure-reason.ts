// What an engine said when its run failed, made safe to show under the reply: a code to look up and one clean line. The code and the line
// go beside the message (`meta.reason`), never into its text: that is sent to outside channels and read again by bots.
import { redactLogLine } from "@zetta/core/redact-log";
import { hasKeyFormat } from "@zetta/core/secrets";

export type FailureReason = {
  /** The engine's own: `ENOENT`, `401 authentication_error`, or how its process ended (`EXIT 1`, `NO REPLY`). */
  code: string;
  text?: string;
};

const TEXT_MAX = 200;
const READ_MAX = 4_000;
/** The errors of the system and of the network an engine passes on. A list, because `ERROR` has the same shape. */
const SYSTEM =
  /\b(E(?:NOENT|ACCES|PERM|EXIST|NOTDIR|ISDIR|MFILE|NOSPC|NOMEM|PIPE|ROFS|ADDRINUSE|ADDRNOTAVAIL|CONNREFUSED|CONNRESET|CONNABORTED|TIMEDOUT|HOSTUNREACH|NETUNREACH|NOTFOUND|AI_AGAIN|PROTO)|CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE)\b/;
const STATUS =
  /\b(?:API Error|HTTP(?:\/\d(?:\.\d)?)?|status(?:[_ ]code)?|error)["']?[:= ]+\(?([45]\d\d)\b|\b([45]\d\d) (?:Unauthorized|Forbidden|Not Found|Too Many Requests|Bad Request|Internal Server Error|Bad Gateway|Service Unavailable)\b/i;
/** `authentication_error`, `overloaded_error`: how the model providers name theirs. */
const TYPE = /\b([a-z]+(?:_[a-z]+)*_error)\b/;

function codeOf(raw: string, exit: number | null | undefined): string {
  const system = SYSTEM.exec(raw)?.[1];
  if (system) return system;
  const status = STATUS.exec(raw);
  const named = [status?.[1] ?? status?.[2], TYPE.exec(raw)?.[1]].filter(Boolean).join(" ");
  return named || (exit ? `EXIT ${exit}` : "NO REPLY");
}

/** One line with no credential, address of a person, folder of the computer or hidden character. Undefined when nothing safe is left. */
function clean(line: string): string | undefined {
  const out = redactLogLine(line)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@")
    .replace(/(\bhttps?:\/\/[^\s?#]+)[?#]\S*/gi, "$1")
    .replace(/[^\s@"'<>():/*]+@[^\s@"'<>():/]+\.[a-z]{2,}/gi, "***")
    // The folder of a person holds their name; of any other path the last part is what helps.
    .replace(/(?:\/(?:Users|home)|[A-Z]:\\Users)[\\/][^\\/\s"':]+(?=$|[\s"':])/g, "~")
    .replace(/(^|[\s"'(=:])(?:~|[A-Z]:)?(?:[\\/][^\\/\s"':()]+){2,}/g, (path, before: string) => {
      if (path.startsWith("://", before.length - 1)) return path;
      return `${before}…/${path.split(/[\\/]/).at(-1)}`;
    })
    // Any long run of letters and digits may be a key we do not know.
    .replace(/[A-Za-z0-9_+=-]{32,}/g, "***")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim();
  if (!out || hasKeyFormat(out)) return undefined;
  return out.length > TEXT_MAX ? `${out.slice(0, TEXT_MAX - 1)}…` : out;
}

/** The line that says what went wrong: of a JSON answer its message, never a step of a stack trace. */
function lineOf(raw: string): string | undefined {
  const message = /"message"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(raw)?.[1];
  if (message) return message.replace(/\\[nrt]/g, " ").replace(/\\(.)/g, "$1");
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /\p{L}/u.test(line) && !/^at\s/.test(line));
  return (
    lines.find((l) => /error|fail|invalid|unknown|unable|cannot|denied|refused|not /i.test(l)) ??
    lines.at(-1)
  );
}

/** `engineText`: what the engine reported as its error; its stderr is read only without one, because tools write there too. */
export function failureReason(failed: {
  engineText?: string | undefined;
  stderr: string;
  exit?: number | null | undefined;
}): FailureReason {
  const raw = (failed.engineText?.trim() || failed.stderr)
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
    .slice(0, READ_MAX);
  const line = lineOf(raw);
  const text = line && clean(line);
  return { code: codeOf(raw, failed.exit), ...(text ? { text } : {}) };
}

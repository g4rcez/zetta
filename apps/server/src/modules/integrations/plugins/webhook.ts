import { assertPublicUrl } from "../../computer/service";
import { PluginError, registerPlugin, type PluginDef } from "./registry";
import { str } from "./rest";
import { untrustedDoc } from "./untrusted";

/**
 * An outgoing webhook: a bot (or a workflow step) sends one POST to an address the person gave it, with a small body. It is how a flow
 * tells another system that something happened ("a file is ready", "the report is done").
 *
 * Safety: the address must be a public http(s) address (never this computer's or a private network), redirects are never followed, the
 * body is at most 16 KB, a call is cut off after 15 seconds, and no header from the caller is sent, so the plugin carries no secret and
 * can leak none. What the other system answers is cut short and framed as data: it never gives the bot orders. Sending changes
 * something outside, so it is a write: in a chat it waits for the same card as any other write, and in a workflow an approval step has
 * to come right before it.
 */
const TIMEOUT_MS = 15_000;
const MAX_BODY = 16_000;
const MAX_ANSWER = 1_500;

type Deps = {
  assertPublic?: (url: string) => Promise<void>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
};
let deps: Deps = {};
/** Test hook: the address check and the transport are replaced. The platform never calls it. */
export const configureWebhook = (next: Deps) => {
  deps = next;
};

export const webhookPlugin: PluginDef = registerPlugin({
  id: "webhook",
  name: "Webhook",
  description:
    "Send a small message to another system's address when something happens in a flow. Public addresses only.",
  icon: "webhook",
  builtin: true,
  category: "other",
  auth: "none",
  fields: [],
  notes:
    "Sends one POST with the text or JSON you give it. No headers or secrets are added, so use an address that carries its own key.",
  guide: () => [
    "Activate the plugin and choose the bots that may use it.",
    "Give a bot the address and what to send. Each send waits for your approval, like any other change outside Zetta.",
    "In a workflow, put an approval step right before the tool step.",
  ],
  kind: "native",
  async status() {
    return { state: "connected" };
  },
  tools: [
    {
      name: "post",
      description:
        "Sends one POST to a public http(s) address. Give `json` (an object) or `text`. Returns the status and the start of the answer.",
      effect: "write",
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string" },
          json: { type: "object" },
          text: { type: "string" },
        },
        required: ["url"],
      },
      handler: async (_c, a) => {
        const url = str(a, "url", 2000);
        const text = typeof a.text === "string" ? a.text : undefined;
        const json =
          a.json !== undefined && a.json !== null && typeof a.json === "object"
            ? a.json
            : undefined;
        if ((text === undefined) === (json === undefined))
          throw new PluginError("INVALID_ARGS", 'Give either "json" (an object) or "text".');
        const body = json !== undefined ? JSON.stringify(json) : text!;
        if (body.length > MAX_BODY)
          throw new PluginError("INVALID_ARGS", `The body is over ${MAX_BODY} characters.`);
        await (deps.assertPublic ?? assertPublicUrl)(url).catch(() => {
          throw new PluginError(
            "BLOCKED_URL",
            "That address is not allowed.",
            "Use a public http(s) address, not this computer or a private network.",
          );
        });
        let res: Response;
        try {
          res = await (deps.fetch ?? fetch)(url, {
            method: "POST",
            headers: { "Content-Type": json !== undefined ? "application/json" : "text/plain" },
            body,
            redirect: "manual",
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
        } catch (e) {
          throw new PluginError(
            "UNREACHABLE",
            "That address could not be reached.",
            "Try again in a moment.",
            { cause: e },
          );
        }
        const answer = (await res.text().catch(() => "")).slice(0, MAX_ANSWER);
        return untrustedDoc(new URL(url).hostname, { status: String(res.status) }, answer);
      },
    },
  ],
});

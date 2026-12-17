import { expect, test } from "bun:test";
import { callActionKind } from "./ask-first";

const call = (tool: string, inner: string) =>
  ({
    kind: "plugin",
    args: {
      plugin: "composio",
      tool,
      args: { tool: inner, arguments: { to: "x@example.invalid" } },
    },
  }) as never;
const none = () => undefined;

test("a Composio call is classified by the tool it runs, whichever of the plugin's tools carries it", () => {
  // The plugin's own tool name says nothing: the kind of action is the inner tool's.
  expect(callActionKind(call("composio_send", "GMAIL_SEND_EMAIL"), none)).toBe(
    callActionKind(call("composio_execute", "GMAIL_SEND_EMAIL"), none),
  );
  expect(callActionKind(call("composio_send", "GMAIL_SEND_EMAIL"), none)).toBe("send");
  expect(callActionKind(call("composio_send", "GITHUB_DELETE_A_REPOSITORY"), none)).toBe("delete");
});

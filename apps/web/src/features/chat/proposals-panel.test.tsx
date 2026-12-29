import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const withQuery = (element: unknown) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {element as never}
  </QueryClientProvider>
);

const win = setupDom();

const ASKER = "01a19da2-3c92-783a-b90d-c35975f3c60c";
const TARGET = "01a19cdc-1326-7da2-928e-99a8c7b1b22f";
const bots = [
  {
    id: ASKER,
    name: "Treinador",
    kind: "specialist",
    avatar: { kind: "image", src: "/avatars/treinador.png" },
  },
  {
    id: TARGET,
    name: "Zetta",
    kind: "chief",
    avatar: { kind: "image", src: "/avatars/zetta.png" },
  },
];
const render = async (proposal: object) => {
  const { ProposalsPanel } = await import("./proposals-panel");
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      withQuery(
        <ProposalsPanel
          proposals={[proposal as never]}
          bots={bots as never}
          notify={() => {}}
          onResolved={() => {}}
          onBotsChanged={() => {}}
        />,
      ),
    ),
  );
  return { host, unmount: () => act(async () => root.unmount()) };
};
// happy-dom elements are not the `lib.dom` types the app is compiled with.
const images = (host: unknown) =>
  [...(host as HTMLElement).querySelectorAll("img")].map((i) => i.getAttribute("src"));

test("a permission request shows the bot that asks, and the bot it is about, with their avatars", async () => {
  const { host, unmount } = await render({
    id: "p1",
    kind: "bot_permission",
    botId: TARGET,
    proposedByBotId: ASKER,
    diff: [
      { field: "bot", from: null, to: "Zetta" },
      { field: "allow", from: null, to: "Bash(git push)" },
    ],
  });
  expect(host.textContent).toContain("Treinador");
  expect(host.textContent).toContain("suggests: Change what a bot may do");
  expect(host.textContent).toContain("Zetta");
  expect(images(host)).toEqual(["/avatars/treinador.png", "/avatars/zetta.png"]);
  await unmount();
});

test("a memory save request shows the bot that asks", async () => {
  const { host, unmount } = await render({
    id: "p2",
    kind: "create_memory_item",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [
      { field: "bot", from: null, to: "Treinador" },
      { field: "memory", from: null, to: "Interview notes" },
    ],
    patch: {},
  });
  expect(host.textContent).toContain("suggests: Save to memory");
  expect(images(host)).toContain("/avatars/treinador.png");
  await unmount();
});

test("a change the chief asks for says what it is, shows each old and new value, and offers Approve", async () => {
  const { host, unmount } = await render({
    id: "p3",
    kind: "chief_action",
    botId: null,
    proposedByBotId: TARGET,
    diff: [
      { field: "bot", from: null, to: "Treinador" },
      { field: "computerMode", from: "off", to: "browser" },
      { field: "add member", from: null, to: "Editor (Reviewer)" },
      { field: "add member", from: null, to: "Writer" },
    ],
    patch: { title: "Change Treinador" },
  });
  expect(host.textContent).toContain("suggests: Change Treinador");
  expect(host.textContent).toContain("Computer: off → browser");
  expect(host.textContent).toContain("Add member: Editor (Reviewer)");
  expect(host.textContent).toContain("Add member: Writer");
  expect(host.textContent).not.toContain("Approve and create");
  // "Always allow" answers this kind of card for good (see approval-rules.ts).
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Reject",
    "Always allow",
    "Approve",
  ]);
  await unmount();
});

test("a card that widens what a bot may do asks for a hold, and says when it expires", async () => {
  const { host, unmount } = await render({
    id: "p4",
    kind: "bot_permission",
    botId: TARGET,
    proposedByBotId: ASKER,
    diff: [{ field: "allow", from: null, to: "Bash(rm:*)" }],
    confirm: "hold",
    expiresAt: new Date(Date.now() + 3.5 * 3_600_000).toISOString(),
  });
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Deny",
    "Hold to approve",
  ]);
  expect(host.textContent).toContain("Expires in 3h");
  await unmount();
});

test("a card of a bot someone else owns says whose it is and is answered each time", async () => {
  const { host, unmount } = await render({
    id: "p-shared",
    kind: "bot_action",
    botId: ASKER,
    proposedByBotId: ASKER,
    sharedFrom: "Ana",
    diff: [{ field: "task", from: null, to: "task add" }],
  });
  expect(host.textContent).toContain("Ana’s bot");
  expect(host.textContent).toContain("Approve");
  expect(host.textContent).not.toContain("Always allow");
  await unmount();
});

test("a card that asks for a click keeps its Approve button", async () => {
  const { host, unmount } = await render({
    id: "p5",
    kind: "chief_action",
    botId: null,
    proposedByBotId: TARGET,
    diff: [{ field: "bot", from: null, to: "Treinador" }],
    patch: { title: "Change Treinador" },
    confirm: "click",
  });
  // "Always allow" answers this kind of card for good (see approval-rules.ts).
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Reject",
    "Always allow",
    "Approve",
  ]);
  await unmount();
});

test("a company chart change is answered each time: no Always allow, no Allow in this chat", async () => {
  const { host, unmount } = await render({
    id: "p6",
    kind: "chief_action",
    botId: null,
    proposedByBotId: TARGET,
    diff: [{ field: "seat", from: null, to: "CTO" }],
    patch: { tool: "org", op: "create", title: "Add the seat CTO" },
  });
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Reject",
    "Approve",
  ]);
  await unmount();
});

test("a card that runs a script on the server shows the whole script in a block and is answered each time", async () => {
  const script = `Run “Report” on the server (host runner), entry file main.sh:\n${"echo line\n".repeat(60)}echo last-line`;
  const { host, unmount } = await render({
    id: "p7",
    kind: "bot_action",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [{ field: "code", from: null, to: script }],
    patch: { calls: [{ kind: "playground", args: { action: "run", id: "x" } }] },
  });
  // Not cut to the length of a one-line value: the person reads all of it.
  expect(host.querySelector("pre")?.textContent).toBe(script);
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Reject",
    "Approve",
  ]);
  await unmount();
});

test("a card for a held call and one for added instructions show their whole text, not a one-line cut", async () => {
  const call = `plugin whatsapp.send_message\nchat: 5511900000000\ntext: ${"word ".repeat(120)}end-of-text`;
  const added = `${"Add a note. ".repeat(60)}last-sentence`;
  const { host, unmount } = await render({
    id: "p8",
    kind: "bot_action",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [
      { field: "plugin", from: null, to: call },
      { field: "appendPrompt", from: "Be brief", to: added },
    ],
    patch: { calls: [] },
  });
  const blocks = [...host.querySelectorAll("pre")].map((p) => p.textContent);
  expect(blocks).toEqual([call, added]);
  await unmount();
});

const buttons = (host: unknown) =>
  [...(host as HTMLElement).querySelectorAll("button")].map((b) => b.textContent);
const kindLines = (host: unknown) =>
  [...(host as HTMLElement).querySelectorAll("[data-action-kind]")].map((p) => p.textContent);

test("a card says its kind of action in words and offers to remember the answer while members choose", async () => {
  const { host, unmount } = await render({
    id: "k1",
    kind: "bot_action",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [{ field: "discussion", from: null, to: "discussion delete Old room" }],
    patch: { calls: [{ kind: "discussion", args: { action: "delete" } }] },
    actionKinds: ["delete"],
    answers: "remember",
    askEveryTime: [],
  });
  expect(kindLines(host)).toEqual(["This deletes something."]);
  expect(buttons(host)).toEqual(["Reject", "Always allow", "Approve"]);
  expect(host.textContent).not.toContain("asks every time");
  await unmount();
});

test("a kind the workspace asks about every time offers only allow once and deny, and says why", async () => {
  const { host, unmount } = await render({
    id: "k2",
    kind: "bot_action",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [{ field: "browser", from: null, to: 'browser click_text "Pay now"' }],
    patch: { calls: [{ kind: "browser", args: { action: "click_text", text: "Pay now" } }] },
    actionKinds: ["pay"],
    answers: "once",
    askEveryTime: ["pay"],
  });
  expect(kindLines(host)).toEqual(["This spends money."]);
  expect(buttons(host)).toEqual(["Reject", "Approve"]);
  expect(host.textContent).toContain("Your workspace asks every time for this kind of action");
  await unmount();
});

test("each kind has its own sentence, and a kind this version does not know is left out", async () => {
  const { host, unmount } = await render({
    id: "k3",
    kind: "bot_action",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [],
    patch: { calls: [{ kind: "plugin", args: {} }] },
    actionKinds: ["delete", "send", "share", "post", "pay", "credentials", "teleport"],
    answers: "remember",
  });
  expect(kindLines(host)).toEqual([
    "This deletes something.",
    "This sends to other people.",
    "This gives other people access.",
    "This publishes in public.",
    "This spends money.",
    "This changes a password, a key or a security setting.",
  ]);
  await unmount();
});

test("a send reads as who gets it, the subject and the text, not as raw arguments", async () => {
  const body = "See you at ten.\nBring the report.";
  const { host, unmount } = await render({
    id: "k4",
    kind: "bot_action",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [
      { field: "plugin", from: null, to: "plugin mail.send_email" },
      { field: "send_to", from: null, to: "ana@example.invalid" },
      { field: "send_subject", from: null, to: "Friday" },
      { field: "send_text", from: null, to: body },
    ],
    patch: { calls: [{ kind: "plugin", args: { plugin: "mail", tool: "send_email" } }] },
    actionKinds: ["send"],
    answers: "remember",
  });
  expect(kindLines(host)).toEqual(["This sends to other people."]);
  expect(host.textContent).toContain("To: ana@example.invalid");
  expect(host.textContent).toContain("Subject: Friday");
  expect(host.textContent).toContain("Text:");
  // The text is shown whole, with its lines.
  expect([...host.querySelectorAll("pre")].map((p) => p.textContent)).toContain(body);
  await unmount();
});

test("a paused tool call says its kind too, and a card without kinds shows no such line", async () => {
  const paused = await render({
    id: "k5",
    kind: "tool_resume",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [],
    patch: {
      plugin: "shop",
      pause: { requestId: "r1", mode: "approval", tool: "delete_item", message: "" },
    },
    actionKinds: ["delete"],
    answers: "once",
    askEveryTime: [],
  });
  expect(kindLines(paused.host)).toEqual(["This deletes something."]);
  await paused.unmount();
  const plain = await render({
    id: "k6",
    kind: "create_routine",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [{ field: "title", from: null, to: "Morning" }],
    patch: {},
    actionKinds: [],
    answers: "remember",
  });
  expect(kindLines(plain.host)).toEqual([]);
  expect(buttons(plain.host)).toEqual(["Reject", "Always allow", "Approve and create"]);
  await plain.unmount();
});

test("a memory, workflow and app card show their long rows whole, under a translated label", async () => {
  const content = `${"Some notes. ".repeat(80)}end-of-content`;
  const steps = `start: a\n${"a: prompt\n  template: step\n  a -> b\n".repeat(30)}last-step`;
  const files = Array.from({ length: 12 }, (_, i) => `lib/a-long-file-name-${i}.ts`).join("\n");
  const { host, unmount } = await render({
    id: "p9",
    kind: "create_memory_item",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [
      { field: "content", from: null, to: content },
      { field: "steps", from: null, to: steps },
      { field: "files", from: null, to: files },
    ],
    patch: {},
  });
  const blocks = [...host.querySelectorAll("pre")].map((p) => p.textContent);
  expect(blocks).toEqual([content, steps, files]);
  expect(host.textContent).toContain("Content:");
  expect(host.textContent).toContain("Files:");
  await unmount();
});

test("a short plugin change reads on one line as old and new value, not as a block", async () => {
  const { host, unmount } = await render({
    id: "p10",
    kind: "chief_action",
    botId: ASKER,
    proposedByBotId: TARGET,
    diff: [{ field: "plugin", from: "off", to: "on" }],
    patch: { title: "Turn on YouTube downloader for Treinador" },
  });
  expect(host.textContent).toContain("Plugin: off → on");
  expect(host.querySelector("pre")).toBeNull();
  await unmount();
});

test("a person who chose to just click gets an Approve button on a card that asks for a hold", async () => {
  const { PreferencesProvider } = await import("../preferences/preferences");
  const realFetch = globalThis.fetch;
  // The preference comes from the account, as the provider reads it.
  globalThis.fetch = (async () =>
    Response.json({ preferences: { approvalMode: "click" } })) as unknown as typeof fetch;
  const { ProposalsPanel } = await import("./proposals-panel");
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      withQuery(
        <PreferencesProvider>
          <ProposalsPanel
            proposals={[
              {
                id: "p6",
                kind: "bot_permission",
                botId: TARGET,
                proposedByBotId: ASKER,
                diff: [{ field: "allow", from: null, to: "Bash(rm:*)" }],
                confirm: "hold",
              } as never,
            ]}
            bots={bots as never}
            notify={() => {}}
            onResolved={() => {}}
            onBotsChanged={() => {}}
          />
        </PreferencesProvider>,
      ),
    ),
  );
  await act(async () => void (await new Promise((r) => setTimeout(r, 40))));
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
    "Deny",
    "Approve",
  ]);
  globalThis.fetch = realFetch;
  await act(async () => root.unmount());
});

test("ProposalCard alone shows one card, disables its buttons while busy and reports the decision", async () => {
  const { ProposalCard } = await import("./proposals-panel");
  const decided: unknown[][] = [];
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const proposal = {
    id: "p7",
    kind: "create_routine",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [{ field: "name", from: null, to: "Morning digest" }],
  } as never;
  const card = (busy: boolean) =>
    withQuery(
      <ProposalCard
        proposal={proposal}
        bots={bots as never}
        conversationId="chat-1"
        busy={busy}
        error="It failed"
        decide={async (...args) => void decided.push(args)}
      />,
    );
  await act(async () => root.render(card(false)));
  const buttons = () => [...(host as unknown as HTMLElement).querySelectorAll("button")];
  expect(buttons().map((b) => b.textContent)).toEqual([
    "Reject",
    "Allow in this chat",
    "Always allow",
    "Approve and create",
  ]);
  expect(host.textContent).toContain("It failed");
  await act(async () => buttons()[1]!.click());
  expect(decided).toEqual([[proposal, true, undefined, undefined, "chat"]]);
  await act(async () => root.render(card(true)));
  expect(buttons().every((b) => b.disabled)).toBe(true);
  await act(async () => root.unmount());
});

test("any long row is shown whole in a block, and a long old value says how much is left out", async () => {
  const instructions = `${"Keep it short. ".repeat(66)}last-sentence`;
  const before = `${"old ".repeat(60)}end-of-old`;
  const { host, unmount } = await render({
    id: "p10",
    kind: "create_bot",
    botId: null,
    proposedByBotId: ASKER,
    diff: [
      { field: "name", from: null, to: "Writer" },
      { field: "instructions", from: null, to: instructions },
    ],
    patch: {},
  });
  expect(instructions.length).toBeGreaterThan(900);
  expect([...host.querySelectorAll("pre")].map((p) => p.textContent)).toEqual([instructions]);
  await unmount();
  const changed = await render({
    id: "p11",
    kind: "chief_action",
    botId: ASKER,
    proposedByBotId: ASKER,
    diff: [{ field: "personality", from: before, to: instructions }],
    patch: {},
  });
  expect([...changed.host.querySelectorAll("pre")].map((p) => p.textContent)).toEqual([
    instructions,
  ]);
  // The old value is cut at 120 characters, and the cut says how many are left out.
  expect(changed.host.querySelector("del")?.textContent).toBe(
    `${before.slice(0, 120)}… ${before.length - 120} more characters`,
  );
  await changed.unmount();
});

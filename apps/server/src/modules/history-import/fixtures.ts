// Small exports in the two known shapes, written by hand with made-up content. Used by the tests of this folder only.

type Node = {
  id: string;
  parent: string | null;
  children: string[];
  message: null | {
    author: { role: string };
    content: { content_type: string; parts?: unknown[]; text?: string };
    create_time: number | null;
    recipient?: string;
  };
};

const node = (
  id: string,
  parent: string | null,
  children: string[],
  role?: string,
  parts?: unknown[],
  create_time: number | null = null,
  recipient?: string,
): Node => ({
  id,
  parent,
  children,
  message: role
    ? {
        author: { role },
        content: { content_type: "text", parts: parts ?? [] },
        create_time,
        ...(recipient ? { recipient } : {}),
      }
    : null,
});
const mapping = (nodes: Node[]) => Object.fromEntries(nodes.map((n) => [n.id, n]));

/** 2024-01-02T03:04:05Z, in seconds. */
export const TREE_CREATED = 1_704_164_645;

/**
 * A `tree` conversation where the person edited their second question: `q2-old`/`a2-old` is the branch they left, `q2`/`a2` the one
 * they kept. It also holds a root without a message, a system message, an empty assistant message, a tool call and a picture part.
 */
export const treeBranching = {
  id: "tree-conv-1",
  title: "Naming a pet turtle",
  create_time: TREE_CREATED,
  update_time: TREE_CREATED + 600,
  current_node: "a2",
  mapping: mapping([
    node("root", null, ["sys"]),
    node("sys", "root", ["q1"], "system", ["You are a fake system prompt."], TREE_CREATED),
    node("q1", "sys", ["a1-empty"], "user", ["Suggest a name for a turtle."], TREE_CREATED + 1),
    node("a1-empty", "q1", ["a1-tool"], "assistant", [""], TREE_CREATED + 2),
    node(
      "a1-tool",
      "a1-empty",
      ["a1"],
      "assistant",
      ["search(turtle names)"],
      TREE_CREATED + 3,
      "browser",
    ),
    node("a1", "a1-tool", ["q2-old", "q2"], "assistant", ["How about Shelly?"], TREE_CREATED + 4),
    node("q2-old", "a1", ["a2-old"], "user", ["Something sillier."], TREE_CREATED + 5),
    node("a2-old", "q2-old", [], "assistant", ["Sir Snaps-a-Lot."], TREE_CREATED + 6),
    node(
      "q2",
      "a1",
      ["a2"],
      "user",
      [
        "Something shorter.",
        { content_type: "image_asset_pointer", asset_pointer: "fake://picture" },
      ],
      TREE_CREATED + 7,
    ),
    node("a2", "q2", [], "assistant", ["Bo."], TREE_CREATED + 8),
  ]),
};

/** A `tree` conversation with nothing a person or the assistant said. */
export const treeEmpty = {
  id: "tree-conv-empty",
  title: "Nothing here",
  create_time: TREE_CREATED,
  update_time: TREE_CREATED,
  current_node: "sys",
  mapping: mapping([
    node("root", null, ["sys"]),
    node("sys", "root", [], "system", ["Fake system prompt."], TREE_CREATED),
  ]),
};

export const treeExport = [treeBranching, treeEmpty];

export const flatConversation = {
  uuid: "flat-conv-1",
  name: "Planning a pretend picnic",
  created_at: "2024-03-04T10:00:00.000000Z",
  updated_at: "2024-03-04T10:05:00.000000Z",
  chat_messages: [
    {
      uuid: "flat-m1",
      sender: "human",
      text: "What should I bring to a picnic?",
      created_at: "2024-03-04T10:00:01.000000Z",
    },
    {
      uuid: "flat-m2",
      sender: "assistant",
      text: "A blanket, sandwiches and lemonade.",
      created_at: "2024-03-04T10:00:09.000000Z",
    },
    { uuid: "flat-m3", sender: "human", text: "   ", created_at: "2024-03-04T10:01:00.000000Z" },
    {
      uuid: "flat-m4",
      sender: "human",
      text: "",
      content: [
        { type: "text", text: "And for dessert?" },
        { type: "tool_use", name: "fake_tool" },
      ],
      created_at: "2024-03-04T10:02:00.000000Z",
    },
    {
      uuid: "flat-m5",
      sender: "system",
      text: "Fake notice.",
      created_at: "2024-03-04T10:02:30.000000Z",
    },
    {
      uuid: "flat-m6",
      sender: "assistant",
      text: "Strawberries.",
      created_at: "2024-03-04T10:03:00.000000Z",
    },
  ],
};

export const flatSecond = {
  uuid: "flat-conv-2",
  name: "",
  created_at: "2024-03-05T08:00:00.000000Z",
  updated_at: "2024-03-05T08:00:10.000000Z",
  chat_messages: [
    {
      uuid: "flat-n1",
      sender: "human",
      text: "Tell me a made-up fact about clouds.",
      created_at: "2024-03-05T08:00:00.000000Z",
    },
    {
      uuid: "flat-n2",
      sender: "assistant",
      text: "Clouds are shy and hide at night.",
      created_at: "2024-03-05T08:00:10.000000Z",
    },
  ],
};

export const flatExport = [flatConversation, flatSecond];

export const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

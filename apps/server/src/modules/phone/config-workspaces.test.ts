// One reader serves every workspace. Each has its own account, and its provider keeps what only it remembers (answers still to be
// given, events already seen): another workspace's request in between must not replace it.
import { describe, expect, test } from "bun:test";
import { uuidv7 } from "@zetta/core/uuid";
import { tenant } from "@zetta/db";
import type { InstallationKeyReader } from "../connections/installation-key";
import { fakeInstallationSettings } from "../installation/testing";
import { createPhoneProviderReader } from "./config";

const [A, B] = [uuidv7(), uuidv7()];
const settings = {
  [A]: fakeInstallationSettings({
    phoneProvider: "telnyx",
    phoneConnectionId: uuidv7(),
    phonePublicKey: "key-a",
    phoneApplicationId: "app-a",
  }),
  [B]: fakeInstallationSettings({
    phoneProvider: "telnyx",
    phoneConnectionId: uuidv7(),
    phonePublicKey: "key-b",
    phoneApplicationId: "app-b",
  }),
};
const keys: InstallationKeyReader = {
  state: async () => "set",
  secret: async (id) => Buffer.from(`secret-${id}`),
};

describe("phone providers of several workspaces", () => {
  test("each workspace keeps its own provider across the others' requests", async () => {
    const built: string[] = [];
    const reader = createPhoneProviderReader({
      load: async () => settings[tenant.current()!]!,
      key: keys,
      create: (s) => {
        built.push(s.phoneApplicationId);
        return { name: "telnyx", account: s.phoneApplicationId } as never;
      },
    });
    const of = (id: string) => tenant.run(id, () => reader.provider("telnyx"));
    const [a1, b1] = [await of(A), await of(B)];
    expect(b1).not.toBe(a1);
    expect(await of(A)).toBe(a1);
    expect(await of(B)).toBe(b1);
    expect(built).toEqual(["app-a", "app-b"]);
  });
});

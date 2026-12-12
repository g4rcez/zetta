import { afterEach, expect, test } from "bun:test";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../features/skills/dom-env";

const win = setupDom();

const { Select } = await import("./ui");

const roots: { unmount: () => void }[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
});

async function mount(node: React.ReactNode) {
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  roots.push(root);
  await act(async () => root.render(node));
  return host;
}

const OPTIONS = [
  { value: "", label: "Anyone" },
  { value: "user", label: "A person" },
  { value: "bot", label: "A bot" },
];
const seen: string[] = [];

function Filter({ start = "" }: { start?: string }) {
  const [value, setValue] = useState(start);
  return (
    <Select
      title="Written by"
      required={false}
      value={value}
      options={OPTIONS}
      onChange={(e) => {
        seen.push(e.target.value);
        setValue(e.target.value);
      }}
    />
  );
}

const shown = (host: Element) => {
  const select = host.querySelector("select") as unknown as HTMLSelectElement;
  // `selectedOptions` of the test DOM is not refreshed by a re-render: read the flag of each option.
  return [...select.options].find((o) => o.selected)?.textContent;
};
const choose = async (host: Element, value: string) => {
  const select = host.querySelector("select") as unknown as HTMLSelectElement;
  await act(async () => {
    // The option's own value: the stand-in for "Anyone" is not the caller's business, so find it by its text.
    const option = [...select.options].find((o) =>
      value === "" ? o.textContent === "Anyone" : o.value === value,
    )!;
    select.value = option.value;
    select.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
  });
};

test("an option whose value is empty is the one shown, not the library's hidden placeholder", async () => {
  const host = await mount(<Filter />);
  expect(shown(host)).toBe("Anyone");
});

test("the empty option can be chosen again after another one, and the handler reads an empty value", async () => {
  seen.length = 0;
  const host = await mount(<Filter />);
  await choose(host, "bot");
  expect(shown(host)).toBe("A bot");
  await choose(host, "");
  expect(shown(host)).toBe("Anyone");
  expect(seen).toEqual(["bot", ""]);
});

test("a select with no empty option, or no value, is the library's own", async () => {
  const host = await mount(
    <Select
      title="Kind"
      required={false}
      value="bot"
      options={[
        { value: "user", label: "A person" },
        { value: "bot", label: "A bot" },
      ]}
      onChange={() => {}}
    />,
  );
  expect(shown(host)).toBe("A bot");
  const values = [...host.querySelectorAll("option")].map(
    (o) => (o as unknown as HTMLOptionElement).value,
  );
  expect(values).toEqual(["", "user", "bot"]);
});

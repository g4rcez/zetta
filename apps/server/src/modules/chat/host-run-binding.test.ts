import { describe, expect, test } from "bun:test";

import { CODE_SHOWN, codeDigest, codeShown } from "./host-run-binding";

const base = {
  title: "Report builder",
  language: "bash",
  runner: "host",
  entry: "main.sh",
  files: [
    { path: "main.sh", content: "echo one\n" },
    { path: "lib.sh", content: "echo two\n" },
  ],
};

describe("the digest that binds a card to the code it showed", () => {
  test("it does not depend on the order of the files, and the title is not part of it", () => {
    expect(codeDigest({ ...base, files: [...base.files].reverse(), title: "Other" })).toBe(
      codeDigest(base),
    );
  });

  test("a changed file, entry, runner or language changes it", () => {
    const same = codeDigest(base);
    const edited = [{ path: "main.sh", content: "echo 1\n" }, base.files[1]!];
    expect(codeDigest({ ...base, files: edited })).not.toBe(same);
    expect(codeDigest({ ...base, entry: "lib.sh" })).not.toBe(same);
    expect(codeDigest({ ...base, runner: "container" })).not.toBe(same);
    expect(codeDigest({ ...base, language: "python" })).not.toBe(same);
  });

  test("two files cannot read as one file holding their bytes", () => {
    const two = {
      ...base,
      files: [
        { path: "a", content: "b" },
        { path: "c", content: "d" },
      ],
    };
    const one = { ...base, files: [{ path: "a", content: "b\0c\0d" }] };
    expect(codeDigest(two)).not.toBe(codeDigest(one));
  });
});

describe("the text a card shows for a script", () => {
  test("it names the script and holds the entry file", () => {
    const text = codeShown(base);
    expect(text).toContain("Report builder");
    expect(text).toContain("main.sh");
    expect(text).toContain("echo one");
    expect(text).toContain("lib.sh");
  });

  test("a file longer than the limit ends in a marker with the number of characters left out", () => {
    const long = [{ path: "main.sh", content: "x".repeat(CODE_SHOWN + 123) }];
    expect(codeShown({ ...base, files: long })).toContain("… 123 more characters");
  });
});

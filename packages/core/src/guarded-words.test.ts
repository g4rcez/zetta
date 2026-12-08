import { expect, test } from "bun:test";
import { guardedWords } from "./guarded-words";

test("deletes, root and mail are found anywhere in a command line", () => {
  expect(guardedWords("ls -la")).toEqual([]);
  expect(guardedWords("rm -rf build")).toEqual(["rm"]);
  expect(guardedWords("cd x && sudo apt install y; echo ok")).toEqual(["sudo"]);
  expect(guardedWords("cat a | mail bob")).toEqual(["mail"]);
  expect(guardedWords("/bin/rm file")).toEqual(["rm"]);
  expect(guardedWords("echo $(rmdir d)")).toEqual(["rmdir"]);
  expect(guardedWords("RM file")).toEqual(["rm"]);
});

test("a word that only contains one is not a match", () => {
  expect(guardedWords("npm run format-check && git status")).toEqual([]);
  expect(guardedWords("cat rmfile.txt farm.log")).toEqual([]);
  expect(guardedWords("echo storm")).toEqual([]);
});

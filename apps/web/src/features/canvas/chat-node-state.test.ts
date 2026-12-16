import { expect, test } from "bun:test";

import { ApiError } from "../chat/chat-client";
import { chatNodeProblem } from "./chat-node-state";

test("a chat the person may not open reads as private", () => {
  expect(chatNodeProblem(new ApiError("no", 403, "forbidden"))).toBe("private");
  expect(chatNodeProblem(new ApiError("gone", 404, "not_found"))).toBe("private");
});

test("any other failure reads as a failure that can be retried", () => {
  expect(chatNodeProblem(new ApiError("boom", 500, "internal"))).toBe("failed");
  expect(chatNodeProblem(new Error("network"))).toBe("failed");
  expect(chatNodeProblem(undefined)).toBe("failed");
});

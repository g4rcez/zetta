import { ApiError } from "../chat/chat-client";

/** A chat the person may not open (403, 404) reads as private; any other failure is a failure that can be retried. */
export const chatNodeProblem = (error: unknown): "private" | "failed" =>
  error instanceof ApiError && (error.status === 403 || error.status === 404)
    ? "private"
    : "failed";

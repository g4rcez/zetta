/** Something the person can fix: its message is shown alone, with no stack. */
export class InfraError extends Error {}

/**
 * Why an update stopped, for the ones the commands know. They are codes of `UpdateReasonCode` in `@zetta/core/update-check`, which this
 * package does not import (the check that they stay a subset is a type test in apps/cli, which sees both).
 */
export type RefusalCode =
  | "NEVER_BACK"
  | "DISK"
  | "MEMORY"
  | "BUILD"
  | "BUILD_TIMEOUT"
  | "INSTALL"
  | "MIGRATE"
  | "NOT_READY_ROLLED_BACK";

/** An update that stopped for a reason the program can name. The message is what the person reads; the code is what a page branches on. */
export class UpdateRefused extends InfraError {
  constructor(
    readonly code: RefusalCode,
    message: string,
  ) {
    super(message);
  }
}

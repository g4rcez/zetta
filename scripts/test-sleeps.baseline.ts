/** Fixed sleeps in test files, per top folder. Lower a number when you remove sleeps; the test fails if a count goes up. */
export const SLEEP_BASELINE = {
  // 6 above the earlier 200 on purpose: tests that wait to show nothing happens (a locked run stays blocked, a second push never comes)
  // cannot poll. They are marked "fixed wait on purpose" in the test.
  "apps/server": 206,
  "apps/web": 116,
  "apps/desktop": 24,
  packages: 3,
} as const;

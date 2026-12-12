/** Fixed sleeps in test files, per top folder. Lower a number when you remove sleeps; the test fails if a count goes up. */
export const SLEEP_BASELINE = {
  "apps/server": 200,
  "apps/web": 117,
  "apps/desktop": 24,
  packages: 3,
} as const;

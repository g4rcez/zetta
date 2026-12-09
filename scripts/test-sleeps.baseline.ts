/** Fixed sleeps in test files, per top folder. Lower a number when you remove sleeps; the test fails if a count goes up. */
export const SLEEP_BASELINE = {
  "apps/server": 201,
  "apps/web": 122,
  "apps/desktop": 24,
  packages: 3,
} as const;

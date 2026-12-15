/** Activity has two views, kept in the address (`?view=updates`). Anything else is the trail. Kept apart from the page so Studio can read it without loading it. */
export type ActivityView = "trail" | "updates";
export const parseActivityView = (raw: unknown): ActivityView =>
  raw === "updates" ? "updates" : "trail";

/** What the trail lists, kept in the address (`?outcome=quota`): all, only what may need a look, or only the stops by a usage limit. */
export const ACTIVITY_OUTCOMES = ["all", "problems", "quota"] as const;
export type ActivityOutcome = (typeof ACTIVITY_OUTCOMES)[number];
export const parseActivityOutcome = (raw: unknown): ActivityOutcome =>
  raw === "problems" || raw === "quota" ? raw : "all";

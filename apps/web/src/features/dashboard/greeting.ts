import { t } from "@/i18n";

/** "Good morning" / "Good afternoon" / "Good evening" for a local hour (0-23). */
export function greeting(hour: number) {
  if (hour < 5) return t("dashboard:greeting.evening");
  if (hour < 12) return t("dashboard:greeting.morning");
  if (hour < 18) return t("dashboard:greeting.afternoon");
  return t("dashboard:greeting.evening");
}

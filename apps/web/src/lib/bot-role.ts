import { botRole } from "@zetta/core/bot-role";

import { t } from "@/i18n";

type RoleSource = Parameters<typeof botRole>[0];

/**
 * `botRole` for the screen: the same line, with the word the package falls back to ("Specialist") in the language shown. Whatever the
 * owner wrote (role, seat title, description) stays as written, and "Chief" is a name.
 */
export function shownBotRole(bot: RoleSource, seatTitle?: string | null): string {
  const written = bot.role?.trim() || seatTitle?.trim() || bot.description?.trim();
  if (written || bot.kind === "chief") return botRole(bot, seatTitle);
  return t("shell:botRole.specialist");
}

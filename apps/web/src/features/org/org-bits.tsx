import {
  BriefcaseIcon,
  BugIcon,
  ChartBarIcon,
  CodeIcon,
  CoinsIcon,
  CompassIcon,
  CrownIcon,
  FlagIcon,
  GearIcon,
  HandshakeIcon,
  HeadsetIcon,
  MegaphoneIcon,
  PaletteIcon,
  PencilIcon,
  ScalesIcon,
  ShieldIcon,
  StarIcon,
  TerminalIcon,
  UsersIcon,
  type Icon,
} from "@phosphor-icons/react";
import type { OrgRank } from "@zetta/core/org";
import type { OrgIcon } from "@zetta/core/org-templates";

import { BotIdentity } from "@/components/bot-identity";
import { IconHint } from "@/components/icon-hint";
import { PersonIdentity } from "@/components/person-identity";
import { t as translate, useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import { cn } from "@zetta/ui/lib/utils";
import type { OrgPosition, OrgProblem } from "./org-api";
import { holderLine } from "./org-graph";
import { rankLabel } from "./org-text";
import type { AvatarValue as BotAvatarValue } from "@/components/bot-avatar";
import { useBotsById } from "../chat/use-bots";

const GLYPHS: Record<OrgIcon, Icon> = {
  briefcase: BriefcaseIcon,
  code: CodeIcon,
  palette: PaletteIcon,
  "chart-bar": ChartBarIcon,
  megaphone: MegaphoneIcon,
  headset: HeadsetIcon,
  scales: ScalesIcon,
  users: UsersIcon,
  coins: CoinsIcon,
  compass: CompassIcon,
  shield: ShieldIcon,
  gear: GearIcon,
  pencil: PencilIcon,
  bug: BugIcon,
  terminal: TerminalIcon,
  handshake: HandshakeIcon,
};

/** The picture of a role template. Decorative: the title is always written next to it. */
export function RoleGlyph({ icon, className }: { icon: OrgIcon; className?: string }) {
  const Glyph = GLYPHS[icon];
  return <Glyph aria-hidden="true" className={cn("size-4 shrink-0", className)} />;
}

const RANK_ICONS: Partial<Record<OrgRank, Icon>> = {
  ceo: CrownIcon,
  executive: StarIcon,
  lead: FlagIcon,
};

/** The mark of a seat that leads: a crown for the CEO, a star for an executive, a flag for a team leader. A member has none. */
export function RankMark({ rank }: { rank: OrgRank }) {
  // Subscribes to the language: the label below is built outside React.
  useTranslation(["org"]);
  const Mark = RANK_ICONS[rank];
  if (!Mark) return null;
  return (
    <IconHint label={rankLabel(rank)}>
      <Mark className="size-4 shrink-0 text-warn" />
    </IconHint>
  );
}

/** What a person reads when a seat shows as open although somebody was put in it. */
export function problemText(p: OrgProblem): string {
  const name = p.was;
  if (p.code === "member_removed") return translate("org:problem.memberRemoved", { name });
  if (p.code === "bot_private")
    return p.mine
      ? translate("org:problem.botPrivateMine", { name })
      : translate("org:problem.botPrivate", { name });
  if (p.code === "bot_archived") return translate("org:problem.botArchived", { name });
  return translate("org:problem.botMissing", { name });
}

/**
 * Whoever holds a seat, drawn by face: a person with their picture, a bot with its avatar and name (never a bare name), or a dashed
 * circle for a seat nobody holds.
 */
/**
 * The pictures of these bots, whole. The chart leaves out a large uploaded picture to stay small, so a seat would show the plain
 * fallback for a bot whose picture the rest of the app shows: this hands back the full one by bot id, read by id.
 */
export function useBotAvatars(
  ids: readonly (string | undefined)[],
): (botId: string, fallback: BotAvatarValue | null) => BotAvatarValue | null {
  const { byId } = useBotsById(ids);
  return (botId, fallback) => byId.get(botId)?.avatar ?? fallback;
}

export function SeatHolder({
  item,
  size = 24,
  className,
}: {
  item: Pick<OrgPosition, "holder" | "problem">;
  size?: number;
  className?: string;
}) {
  const { t } = useTranslation(["org"]);
  const h = item.holder;
  const avatarOf = useBotAvatars([h?.kind === "bot" ? h.botId : undefined]);
  if (h?.kind === "bot")
    return (
      <BotIdentity
        bot={{ id: h.botId, name: h.name, avatar: avatarOf(h.botId, h.avatar) }}
        size={size}
        // The seat title is already printed beside the holder, so it is not the fallback here.
        sub={
          h.private && !h.mine
            ? t("seat.privateBot")
            : shownBotRole({ role: h.role, description: h.description })
        }
        trailing={
          h.private ? (
            <span className="shrink-0 rounded border px-1 text-xs font-normal text-muted-foreground">
              {h.mine ? t("seat.privateToYou") : t("seat.private")}
            </span>
          ) : undefined
        }
        className={className}
      />
    );
  if (h?.kind === "person")
    return (
      <PersonIdentity
        // A seat on the chart and a row of the list have a fixed height: only the big form (the seat's own page) adds the job title.
        person={{ name: h.name, avatar: h.avatar, title: size >= 32 ? h.jobTitle : undefined }}
        size={size}
        className={cn("gap-2", className)}
      />
    );
  return (
    <span className={cn("flex min-w-0 items-center gap-2 text-muted-foreground", className)}>
      <span
        aria-hidden="true"
        style={{ width: size, height: size }}
        className="shrink-0 rounded-full border border-dashed"
      />
      <span className="min-w-0 truncate text-sm">{holderLine(item)}</span>
    </span>
  );
}

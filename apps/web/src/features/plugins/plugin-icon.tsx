import {
  AppWindowIcon,
  AtIcon,
  BugIcon,
  PhoneCallIcon,
  PhoneIcon,
  PhoneIncomingIcon,
  PhoneOutgoingIcon,
  BookOpenIcon,
  ChartLineIcon,
  CloudIcon,
  CreditCardIcon,
  DatabaseIcon,
  GitBranchIcon,
  GlobeIcon,
  HouseIcon,
  KeyIcon,
  BooksIcon,
  ListChecksIcon,
  EnvelopeIcon,
  ChatCircleIcon,
  NotebookIcon,
  PlugIcon,
  PlugsConnectedIcon,
  KanbanIcon,
  SubtitlesIcon,
  WaveformIcon,
  ReceiptIcon,
  TriangleIcon,
  AppleLogoIcon,
  PaletteIcon,
  WebhooksLogoIcon,
  XLogoIcon,
  YoutubeLogoIcon,
} from "@phosphor-icons/react";
import type { ComponentType } from "react";

import ahrefs from "./logos/ahrefs.svg";
import bitwarden from "./logos/bitwarden.svg";
import canva from "./logos/canva.svg";
import elevenlabs from "./logos/elevenlabs.svg";
import figma from "./logos/figma.svg";
import firecrawl from "./logos/firecrawl.png";
import chromeDevtools from "./logos/chrome-devtools.png";
import cloudflare from "./logos/cloudflare.png";
import composio from "./logos/composio.png";
import context7 from "./logos/context7.png";
import github from "./logos/github.svg";
import { GoogleLogo } from "./google-connect";
import homeassistant from "./logos/homeassistant.svg";
import linear from "./logos/linear.svg";
import meta from "./logos/meta.png";
import neon from "./logos/neon.svg";
import notion from "./logos/notion.png";
import obsidian from "./logos/obsidian.svg";
import onepassword from "./logos/1password.svg";
import openbao from "./logos/openbao.svg";
import telnyx from "./logos/telnyx.png";
import twilio from "./logos/twilio.png";
import playwright from "./logos/playwright.svg";
import postgresql from "./logos/postgresql.svg";
import railway from "./logos/railway.svg";
import stripe from "./logos/stripe.svg";
import posthog from "./logos/posthog.svg";
import sentry from "./logos/sentry.png";
import semrush from "./logos/semrush.png";
import slack from "./logos/slack.svg";
import supabase from "./logos/supabase.svg";
import trello from "./logos/trello.svg";
import vercel from "./logos/vercel.svg";
import { RedditLogo } from "./reddit-connect";
import { TelegramLogo } from "./telegram-logo";
import whatsapp from "./logos/whatsapp.svg";

type IconProps = { className?: string; "aria-hidden"?: boolean };

const ICONS: Record<string, ComponentType<IconProps>> = {
  webhook: WebhooksLogoIcon,
  bug: BugIcon,
  "bug-play": BugIcon,
  "chart-line": ChartLineIcon,
  cloud: CloudIcon,
  "credit-card": CreditCardIcon,
  "book-open": BookOpenIcon,
  github: GitBranchIcon,
  "list-checks": ListChecksIcon,
  notebook: NotebookIcon,
  library: BooksIcon,
  globe: GlobeIcon,
  mail: EnvelopeIcon,
  envelope: EnvelopeIcon,
  at: AtIcon,
  "app-window": AppWindowIcon,
  phone: PhoneIcon,
  "phone-incoming": PhoneIncomingIcon,
  "phone-outgoing": PhoneOutgoingIcon,
  "phone-call": PhoneCallIcon,
  "message-circle": ChatCircleIcon,
  telegram: TelegramLogo,
  reddit: RedditLogo,
  "x-logo": XLogoIcon,
  composio: PlugsConnectedIcon,
  "key-round": KeyIcon,
  database: DatabaseIcon,
  kanban: KanbanIcon,
  waveform: WaveformIcon,
  subtitles: SubtitlesIcon,
  receipt: ReceiptIcon,
  triangle: TriangleIcon,
  "apple-logo": AppleLogoIcon,
  palette: PaletteIcon,
  home: HouseIcon,
  youtube: YoutubeLogoIcon,
};

/** Brand marks downloaded from each vendor's own site (favicon / brand asset), keyed by plugin id. `plate` sits a light tile behind marks that are dark-on-transparent; `corners: "none"` keeps a mark whose own outline is not a square. */
const LOGOS: Record<string, { src: string; plate?: boolean; corners?: "round" | "none" }> = {
  ahrefs: { src: ahrefs, corners: "none" },
  sentry: { src: sentry },
  posthog: { src: posthog },
  cloudflare: { src: cloudflare },
  "cloudflare-docs": { src: cloudflare },
  github: { src: github, plate: true },
  homeassistant: { src: homeassistant, corners: "none" },
  linear: { src: linear },
  "meta-ads": { src: meta, corners: "none" },
  neon: { src: neon },
  railway: { src: railway, plate: true },
  stripe: { src: stripe },
  notion: { src: notion },
  context7: { src: context7 },
  playwright: { src: playwright },
  "chrome-devtools": { src: chromeDevtools },
  whatsapp: { src: whatsapp },
  composio: { src: composio },
  "1password": { src: onepassword },
  bitwarden: { src: bitwarden },
  openbao: { src: openbao, corners: "none" },
  telnyx: { src: telnyx },
  twilio: { src: twilio },
  postgres: { src: postgresql },
  semrush: { src: semrush, corners: "none" },
  slack: { src: slack, corners: "none" },
  trello: { src: trello, corners: "none" },
  supabase: { src: supabase, corners: "none" },
  "supabase-mcp": { src: supabase, corners: "none" },
  obsidian: { src: obsidian, corners: "none" },
  canva: { src: canva, corners: "none" },
  vercel: { src: vercel, plate: true },
  "vercel-mcp": { src: vercel, plate: true },
  elevenlabs: { src: elevenlabs, plate: true },
  figma: { src: figma, corners: "none" },
  firecrawl: { src: firecrawl },
};

/** Logo for a plugin: its vendor's brand mark when we have one, else the icon key named by the definition (unknown names fall back to a plug). */
export function PluginIcon({
  id,
  name,
  className = "size-5",
}: {
  id?: string;
  name: string;
  className?: string;
}) {
  if (id === "google") return <GoogleLogo className={className} />;
  const logo = id ? LOGOS[id] : undefined;
  // No zoom: a decorative logo (alt="").
  if (logo)
    return (
      <img
        src={logo.src}
        alt=""
        aria-hidden
        draggable={false}
        loading="lazy"
        className={`${className} shrink-0 object-contain ${logo.corners === "none" ? "" : "rounded-[22%]"} ${logo.plate ? "bg-white p-px" : ""}`}
      />
    );
  const Icon = ICONS[name] ?? PlugIcon;
  return <Icon aria-hidden className={className} />;
}

/** Whether a plugin has its own icon: its brand logo (by id) or the icon key its definition names. An unknown key falls back to the generic plug. */
export const hasPluginIcon = (name: string, id?: string) =>
  name in ICONS || (id ? id in LOGOS : false);

import { webStaticRoutes } from "./modules/web-static/routes";
import { createDesktopLinkRoutes } from "./modules/desktop-link/routes";
import { createLauncherRoutes } from "./modules/updates/routes";
import { createDeviceRoutes, type DeviceServices } from "./modules/devices/routes";
import { createTerminalRoutes, type TerminalServices } from "./modules/terminal/routes";
import { cors } from "@elysiajs/cors";
import { Elysia } from "elysia";
import { createAuthMiddleware, type BetterAuthInstance } from "evlog/better-auth";
import { evlog, type EvlogElysiaOptions } from "evlog/elysia";

import { stampClientIp } from "./client-ip";
import { responseEncoding } from "./response-encoding";
import { healthRoutes } from "./health";
import { metaRoutes } from "./modules/meta/routes";
import type { Role } from "./role";
import { workerOnlyGuard } from "./worker-only";
import { createChatRoutes, type ChatServices } from "./modules/chat/routes";
import { createEventRoutes, type EventServices } from "./modules/events/routes";
import { createComputerRoutes, type ComputerServices } from "./modules/computer/routes";
import { createComputerCopyRoutes } from "./modules/computer-copies/routes";
import { createInstallationRoutes, type InstallationServices } from "./modules/installation/routes";
import {
  createServerMonitorRoutes,
  httpCounter,
  type HttpStats,
  type ServerMonitorServices,
} from "./modules/server-monitor/routes";
import { createUsageRoutes, type UsageServices } from "./modules/usage/routes";
import { createAuditRoutes, type AuditServices } from "./modules/audit/routes";
import { createBudgetRoutes, type BudgetServices } from "./modules/budget/routes";
import { createPortalRoutes, type PortalServices } from "./modules/portal/routes";
import { createDriveRoutes, type DriveServices } from "./modules/drive/routes";
import { createReviewRoutes, type ReviewServices } from "./modules/reviews/routes";
import { createSettingsRoutes, type SettingsServices } from "./modules/settings/routes";
import {
  createWorkspaceRuleRoutes,
  type WorkspaceRuleServices,
} from "./modules/workspace-rules/routes";
import {
  createWorkspaceRoutes,
  withWorkspaces,
  type WorkspaceServices,
} from "./modules/workspaces/routes";
import {
  createEngineAccountRoutes,
  type EngineAccountServices,
} from "./modules/engine-accounts/routes";
import { createEngineSetupRoutes, type EngineSetupServices } from "./modules/engines/routes";
import { createFirecrawlRoutes, type FirecrawlServices } from "./modules/firecrawl/routes";
import { createProductRoutes, type ProductServices } from "./modules/products/routes";
import { createConnectionRoutes, type ConnectionServices } from "./modules/connections/routes";
import { createAguiRoutes } from "./modules/agui/routes";
import { createMailRoutes, type MailServices } from "./modules/mail/routes";
import { createIntegrationRoutes, type IntegrationServices } from "./modules/integrations/routes";
import { createDecisionRoutes, type DecisionServices } from "./modules/decisions/routes";
import { createFeatureRoutes, type FeatureServices } from "./modules/features/routes";
import { createAgendaRoutes, type AgendaServices } from "./modules/agenda/routes";
import { createKnowledgeRoutes, type KnowledgeServices } from "./modules/knowledge/routes";
import { createMemoryRoutes, type MemoryServices } from "./modules/memory/routes";
import { createOutputStyleRoutes, type OutputStyleServices } from "./modules/output-styles/routes";
import { createSkillRoutes, type SkillServices } from "./modules/skills/routes";
import { createBotImportRoutes, type BotImportServices } from "./modules/bot-import/routes";
import {
  createHistoryImportRoutes,
  type HistoryImportServices,
} from "./modules/history-import/routes";
import { createPlaygroundRoutes, type PlaygroundServices } from "./modules/playground/routes";
import { createAppsRoutes, type AppsServices } from "./modules/apps/routes";
import { createBotSharingRoutes, type BotSharingServices } from "./modules/bot-sharing/routes";
import { createCanvasRoutes, type CanvasServices } from "./modules/canvas/routes";
import { createSearchRoutes, type SearchServices } from "./modules/search/routes";
import { createPreferenceRoutes, type PreferenceServices } from "./modules/preferences/routes";
import { createPushRoutes, type PushServices } from "./modules/push/routes";
import { createProfileRoutes, type ProfileServices } from "./modules/profile/routes";
import { createAvatarRoutes, type AvatarServices } from "./modules/avatars/routes";
import { createTaskRoutes, type TaskServices } from "./modules/tasks/routes";
import { createCatchUpRoutes, type CatchUpServices } from "./modules/catch-up/routes";
import { createBriefRoutes, type BriefServices } from "./modules/brief/routes";
import { createBotQualityRoutes, type BotQualityServices } from "./modules/bot-quality/routes";
import {
  createLearningRoutes,
  createLessonRoutes,
  type LearningServices,
  type LessonServices,
} from "./modules/learning/routes";
import { createTranscribeRoutes, type TranscribeServices } from "./modules/transcribe/routes";
import { createSpeechRoutes, type SpeechServices } from "./modules/speech/routes";
import { createVoiceRoutes, type VoiceServices } from "./modules/voice/routes";
import { createPhoneRoutes, type PhoneServices } from "./modules/phone/routes";
import { createOrgRoutes, type OrgServices } from "./modules/org/routes";
import { createProjectRoutes, type ProjectServices } from "./modules/projects/routes";
import { createArtifactRoutes, type ArtifactServices } from "./modules/artifacts/routes";
import { createDiscussionRoutes, type DiscussionServices } from "./modules/discussions/routes";
import { createTeamRoutes, type TeamServices } from "./modules/teams/routes";
import { createInboundRoutes, type InboundServices } from "./modules/inbound/routes";
import { createIdentityRoutes, type IdentityServices } from "./modules/identity/routes";
import { createBotClaudeRoutes, type BotClaudeServices } from "./modules/bot-claude/routes";
import { createZettaMcpRoutes, type ZettaMcpRouteServices } from "./modules/zetta-mcp/routes";
import { createEngineRuleRoutes, createRunToolRoutes } from "./modules/run-tools/routes";

export interface AppAuth extends BetterAuthInstance {
  handler: (request: Request) => Response | Promise<Response>;
}

export type CreateAppOptions = {
  auth: AppAuth;
  identity?: IdentityServices;
  installation?: InstallationServices;
  /** The Server page for whoever runs the server (modules/server-monitor). */
  serverMonitor?: ServerMonitorServices;
  /** The Usage page: tokens per person, bot and model (modules/usage). */
  usage?: UsageServices;
  /** The sealed activity trail: export and verify (modules/audit). */
  audit?: AuditServices;
  /** The workspace drive (modules/drive). */
  drive?: DriveServices;
  /** Reviews of videos and pictures (modules/reviews). */
  reviews?: ReviewServices;
  /** Client portals (modules/portal). */
  portal?: PortalServices;
  /** Monthly budgets for bots (modules/budget). */
  budget?: BudgetServices;
  /** Where answered requests are counted for that page. Without it nothing is counted. */
  httpStats?: HttpStats;
  settings?: SettingsServices;
  /** What bots may do in the workspace, decided by its administrators (modules/workspace-rules). */
  workspaceRules?: WorkspaceRuleServices;
  workspaces?: WorkspaceServices;
  engineAccounts?: EngineAccountServices;
  engineSetup?: EngineSetupServices;
  firecrawl?: FirecrawlServices;
  /** A supermarket product by its barcode (modules/products). */
  products?: ProductServices;
  chat?: ChatServices;
  events?: EventServices;
  features?: FeatureServices;
  decisions?: DecisionServices;
  computer?: ComputerServices;
  connections?: ConnectionServices;
  mail?: MailServices;
  integrations?: IntegrationServices;
  agenda?: AgendaServices;
  tasks?: TaskServices;
  catchUp?: CatchUpServices;
  /** The Chief's brief, the marks on raised cards and each bot's list of what is worth raising (modules/brief). */
  brief?: BriefServices;
  projects?: ProjectServices;
  org?: OrgServices;
  botQuality?: BotQualityServices;
  learning?: LearningServices;
  lessons?: LessonServices;
  transcribe?: TranscribeServices;
  speech?: SpeechServices;
  /** Spoken conversations with a bot: ticket and WebSocket (modules/voice). */
  voice?: VoiceServices;
  /** Phone numbers of bots: request, approval, release, PIN (modules/phone). */
  phone?: PhoneServices;
  preferences?: PreferenceServices;
  /** Web Push: the public key, the person's devices, subscribe, unsubscribe and a test (modules/push). */
  push?: PushServices;
  profile?: ProfileServices;
  avatars?: AvatarServices;
  search?: SearchServices;
  knowledge?: KnowledgeServices;
  memory?: MemoryServices;
  outputStyles?: OutputStyleServices;
  skills?: SkillServices;
  botImport?: BotImportServices;
  historyImport?: HistoryImportServices;
  playground?: PlaygroundServices;
  apps?: AppsServices;
  botSharing?: BotSharingServices;
  canvas?: CanvasServices;
  artifacts?: ArtifactServices;
  discussions?: DiscussionServices;
  teams?: TeamServices;
  inbound?: InboundServices;
  botClaude?: BotClaudeServices;
  zettaMcp?: ZettaMcpRouteServices;
  /** The computer as MCP tools inside a Claude Code run (computer/run-tools.ts). */
  runTools?: Parameters<typeof createRunToolRoutes>[0];
  webOrigin: string;
  /** Where this server's API answers, for `GET /api/meta`. Defaults to `webOrigin`. */
  apiOrigin?: string;
  desktopOrigins: readonly string[];
  /** Optional; without it evlog writes plain console logs. */
  drain?: EvlogElysiaOptions["drain"];
  /** A built web app (`apps/web/dist`) to serve at the root, so one address holds the UI and the API. Without it `GET /` answers `OK`. */
  webDist?: string;
  /** The link the desktop app uses to give this server a way into the owner's other Zetta server, with the secret that guards it. */
  desktopLink?: { link: Parameters<typeof createDesktopLinkRoutes>[0]; token: string };
  /** The `zetta` program on the host that runs this server, and the token it reports with (see modules/updates/launcher.ts). */
  launcher?: {
    launcher: Parameters<typeof createLauncherRoutes>[0];
    token: string;
    checkMode: Parameters<typeof createLauncherRoutes>[2];
  };
  /** Computers paired through the desktop app (see modules/devices). */
  devices?: DeviceServices;
  /** Commands the person runs from any of their devices, on a computer or in the server's sandbox (see modules/terminal). */
  terminal?: TerminalServices;
  /** `api` refuses the requests only the worker can serve (see worker-only.ts). Default `all`: one process does everything. */
  role?: Role;
  /** Readiness for a load balancer: true when this instance can serve (the database answers). `GET /readyz` is 503 otherwise. */
  ready?: () => Promise<boolean>;
};

export function createApp({
  auth,
  identity,
  installation,
  serverMonitor,
  usage,
  audit,
  drive,
  reviews,
  portal,
  budget,
  httpStats,
  settings,
  workspaceRules,
  workspaces,
  engineAccounts,
  engineSetup,
  firecrawl,
  products,
  chat,
  events,
  features,
  decisions,
  computer,
  connections,
  mail,
  integrations,
  agenda,
  tasks,
  catchUp,
  brief,
  projects,
  org,
  botQuality,
  learning,
  lessons,
  transcribe,
  speech,
  voice,
  phone,
  preferences,
  push,
  profile,
  avatars,
  search,
  knowledge,
  memory,
  outputStyles,
  skills,
  botImport,
  historyImport,
  playground,
  apps,
  botSharing,
  canvas,
  artifacts,
  discussions,
  teams,
  inbound,
  botClaude,
  zettaMcp,
  runTools,
  webOrigin,
  apiOrigin = webOrigin,
  desktopOrigins,
  drain,
  role = "all",
  webDist,
  desktopLink,
  launcher,
  devices,
  terminal,
  ready,
}: CreateAppOptions) {
  // Telemetry must never receive private auth/driver exceptions. Authorization
  // uses the original auth service independently and still fails closed.
  const identifyUser = createAuthMiddleware(
    {
      api: {
        async getSession(input) {
          try {
            return await auth.api.getSession(input);
          } catch {
            return null;
          }
        },
      },
    },
    {
      exclude: ["/api/auth/**", "/healthz", "/readyz", "/api/launcher/**"],
      maskEmail: true,
    },
  );

  // systemRouter: false keeps routing in Elysia's own fetch handler. With Bun's native route table (`Bun.serve({ routes })`), Bun
  // 1.3.14 segfaults in routeListGetCached while serving a request under `bun --hot` (crash report decoded 2026-10-26), taking
  // the API and every live VNC session down with it.
  // Each request runs for its own person's workspace once it knows them (modules/workspaces/request-context.ts).
  return withWorkspaces(
    new Elysia({ systemRouter: false })
      .mapResponse({ as: "global" }, ({ response, set }) => {
        if (response instanceof Response) set.status = response.status;
      })
      // The `zetta` program on the host reports to /api/launcher every 10 seconds: that is not a request worth a log line.
      .use(
        evlog({
          ...(drain ? { drain } : {}),
          exclude: ["/healthz", "/readyz", "/api/launcher/**"],
        }),
      )
      // Typed as a plain Elysia, like the routes below: it keeps this long chain inside what the compiler can check.
      .use(httpStats ? (httpCounter(httpStats) as unknown as Elysia) : new Elysia())
      .derive(async ({ request, log }) => {
        const { pathname } = new URL(request.url);
        // With a web build served from here, everything outside /api is the page and its files: nothing there acts for a person, and a
        // session lookup for each of them costs the database several queries a file.
        if (!webDist || pathname.startsWith("/api/"))
          await identifyUser(log, request.headers, pathname);
        return {};
      })
      .use(
        cors({
          origin: [webOrigin, ...desktopOrigins],
          methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
          // X-Zetta-Workspace: the workspace a tab works in (modules/workspaces/request-context.ts).
          allowedHeaders: ["Content-Type", "Authorization", "X-Zetta-Workspace"],
          credentials: true,
        }),
      )
      .use(responseEncoding())
      // Typed as a plain Elysia: one more fully typed `.use` makes this chain too complex for the compiler.
      .use(role === "api" ? (workerOnlyGuard() as unknown as Elysia) : new Elysia())
      .use(healthRoutes(ready) as unknown as Elysia)
      .use(metaRoutes(webOrigin, apiOrigin) as unknown as Elysia)
      // Preset pictures are public files; uploaded ones need `avatars` (a signed-in member).
      .use(createAvatarRoutes(avatars) as unknown as Elysia)
      .all("/api/auth/*", async (context) => {
        const { request, status, server } = context;
        if (["POST", "GET"].includes(request.method)) {
          stampClientIp(request, server?.requestIP(request)?.address);
          return auth.handler(request);
        }
        return status(405);
      })
      .use(zettaMcp ? createZettaMcpRoutes(zettaMcp, auth.handler) : new Elysia())
      .use(runTools ? createRunToolRoutes(runTools) : new Elysia())
      // Only a run's own token is accepted: the workspace rules hook of Claude Code (modules/workspace-rules/engine-hook.ts).
      .use(createEngineRuleRoutes() as unknown as Elysia)
      .use(
        devices
          ? (createDeviceRoutes(devices, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        terminal
          ? (createTerminalRoutes(terminal, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        desktopLink
          ? (createDesktopLinkRoutes(desktopLink.link, desktopLink.token) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        launcher
          ? (createLauncherRoutes(
              launcher.launcher,
              launcher.token,
              launcher.checkMode,
            ) as unknown as Elysia)
          : new Elysia(),
      )
      .use(identity ? createIdentityRoutes(identity, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(
        installation
          ? createInstallationRoutes(installation, [webOrigin, ...desktopOrigins])
          : new Elysia(),
      )
      .use(
        serverMonitor
          ? (createServerMonitorRoutes(serverMonitor) as unknown as Elysia)
          : new Elysia(),
      )
      .use(usage ? (createUsageRoutes(usage) as unknown as Elysia) : new Elysia())
      .use(
        audit
          ? (createAuditRoutes(audit, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        drive
          ? (createDriveRoutes(drive, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        reviews
          ? (createReviewRoutes(reviews, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        budget
          ? (createBudgetRoutes(budget, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        portal
          ? (createPortalRoutes(
              portal,
              [webOrigin, ...desktopOrigins],
              webOrigin,
            ) as unknown as Elysia)
          : new Elysia(),
      )
      // Typed as a plain Elysia: one more fully typed `.use` makes this chain too complex for the compiler.
      .use(
        settings
          ? (createSettingsRoutes(settings, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        workspaceRules
          ? (createWorkspaceRuleRoutes(workspaceRules, [
              webOrigin,
              ...desktopOrigins,
            ]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        workspaces
          ? (createWorkspaceRoutes(workspaces, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        engineAccounts
          ? (createEngineAccountRoutes(engineAccounts, [
              webOrigin,
              ...desktopOrigins,
            ]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        engineSetup
          ? (createEngineSetupRoutes(engineSetup, [
              webOrigin,
              ...desktopOrigins,
            ]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        firecrawl
          ? (createFirecrawlRoutes(firecrawl, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        products
          ? (createProductRoutes(products, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(chat ? createChatRoutes(chat, [webOrigin, ...desktopOrigins]) : new Elysia())
      // Typed as a plain Elysia: one more fully typed `.use` makes this chain too complex for the compiler.
      .use(
        events
          ? (createEventRoutes(events, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(features ? createFeatureRoutes(features, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(
        decisions ? createDecisionRoutes(decisions, [webOrigin, ...desktopOrigins]) : new Elysia(),
      )
      .use(computer ? createComputerRoutes(computer, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(
        computer?.copies
          ? (createComputerCopyRoutes(computer.copies, computer.access, [
              webOrigin,
              ...desktopOrigins,
            ]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        connections
          ? createConnectionRoutes(connections, [webOrigin, ...desktopOrigins])
          : new Elysia(),
      )
      .use(
        connections?.agui
          ? (createAguiRoutes({ access: connections.access, agents: connections.agui }, [
              webOrigin,
              ...desktopOrigins,
            ]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        mail
          ? (createMailRoutes(mail, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        integrations
          ? createIntegrationRoutes(integrations, [webOrigin, ...desktopOrigins])
          : new Elysia(),
      )
      .use(agenda ? createAgendaRoutes(agenda, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(tasks ? createTaskRoutes(tasks, [webOrigin, ...desktopOrigins]) : new Elysia())
      // Typed as a plain Elysia: one more fully typed `.use` makes this chain too complex for the compiler.
      .use(
        catchUp
          ? (createCatchUpRoutes(catchUp, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        brief
          ? (createBriefRoutes(brief, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        projects
          ? (createProjectRoutes(projects, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        org
          ? (createOrgRoutes(org, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        botQuality
          ? (createBotQualityRoutes(botQuality, [
              webOrigin,
              ...desktopOrigins,
            ]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        learning
          ? (createLearningRoutes(learning, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        lessons
          ? (createLessonRoutes(lessons, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        transcribe
          ? (createTranscribeRoutes(transcribe, [
              webOrigin,
              ...desktopOrigins,
            ]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        speech
          ? (createSpeechRoutes(speech, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        voice
          ? (createVoiceRoutes(voice, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        phone
          ? (createPhoneRoutes(phone, [webOrigin, ...desktopOrigins]) as unknown as Elysia)
          : new Elysia(),
      )
      .use(
        preferences
          ? createPreferenceRoutes(preferences, [webOrigin, ...desktopOrigins])
          : new Elysia(),
      )
      .use(push ? createPushRoutes(push, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(profile ? createProfileRoutes(profile, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(search ? createSearchRoutes(search) : new Elysia())
      .use(
        knowledge ? createKnowledgeRoutes(knowledge, [webOrigin, ...desktopOrigins]) : new Elysia(),
      )
      .use(memory ? createMemoryRoutes(memory, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(
        outputStyles
          ? createOutputStyleRoutes(outputStyles, [webOrigin, ...desktopOrigins])
          : new Elysia(),
      )
      .use(skills ? createSkillRoutes(skills, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(
        botImport ? createBotImportRoutes(botImport, [webOrigin, ...desktopOrigins]) : new Elysia(),
      )
      .use(
        historyImport
          ? createHistoryImportRoutes(historyImport, [webOrigin, ...desktopOrigins])
          : new Elysia(),
      )
      .use(
        playground
          ? createPlaygroundRoutes(playground, [webOrigin, ...desktopOrigins])
          : new Elysia(),
      )
      .use(apps ? createAppsRoutes(apps, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(
        botSharing
          ? createBotSharingRoutes(botSharing, [webOrigin, ...desktopOrigins])
          : new Elysia(),
      )
      .use(canvas ? createCanvasRoutes(canvas, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(
        artifacts ? createArtifactRoutes(artifacts, [webOrigin, ...desktopOrigins]) : new Elysia(),
      )
      .use(
        discussions
          ? createDiscussionRoutes(discussions, [webOrigin, ...desktopOrigins])
          : new Elysia(),
      )
      .use(teams ? createTeamRoutes(teams, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(inbound ? createInboundRoutes(inbound, [webOrigin, ...desktopOrigins]) : new Elysia())
      .use(
        botClaude ? createBotClaudeRoutes(botClaude, [webOrigin, ...desktopOrigins]) : new Elysia(),
      )
      .use(
        webDist
          ? (webStaticRoutes(webDist) as unknown as Elysia)
          : (new Elysia().get("/", () => "OK") as unknown as Elysia),
      ),
  );
}

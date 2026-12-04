// The production server: 1 vCPU, 4 GB of RAM, Arch Linux. The values that name the machine come from `.env.production` (untracked).
import { defineEnvironment } from "../src/vps/environment";

export default defineEnvironment((values) => ({
  host: values.DEPLOY_HOST!,
  domain: values.DEPLOY_DOMAIN!,
  ssh: {
    user: values.DEPLOY_SSH_USER ?? "deploy",
    port: values.DEPLOY_SSH_PORT ?? 22,
    identityFile: values.DEPLOY_SSH_KEY,
  },
  acmeEmail: values.DEPLOY_ACME_EMAIL,
  agents: ["claude-code", "codex", "pi"],
  // Each bot run in a container of its own: what keeps one person's subscription from another's (docs/operations/agent-accounts.md).
  sandbox: "podman",
  swapGiB: 4,
  postgres: {
    sharedBuffers: "512MB",
    effectiveCacheSize: "1536MB",
    workMem: "8MB",
    maintenanceWorkMem: "128MB",
    maxConnections: 40,
    appPool: 10,
  },
  // The server and the bot runs it starts.
  service: { memoryHigh: "2G", memoryMax: "2.6G" },
  keep: { releases: 5, backups: 7 },
}));

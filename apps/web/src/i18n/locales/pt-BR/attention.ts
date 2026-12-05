import type { Catalog } from "../../catalog";
import type { attention as en } from "../en/attention";

export const attention = {
  approvalNeeded: "{{name}} precisa da sua aprovação",
  approvalNeededUnnamed: "Um bot precisa da sua aprovação",
  waiting: "{{count}} aguardando",
  newReply: "Nova resposta",
  routineRan: "Rotina executada: {{title}}",
  artifactReady: "Artefato pronto: {{title}}",
} satisfies Catalog<typeof en>;

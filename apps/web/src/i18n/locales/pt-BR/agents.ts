import type { Catalog } from "../../catalog";
import type { agents as en } from "../en/agents";

export const agents = {
  resumed: "Agentes retomados. Rotinas e mensagens em espera continuam.",
  pausedStopped_one: "Agentes pausados. {{count}} resposta em andamento foi interrompida.",
  pausedStopped_many: "Agentes pausados. {{count}} respostas em andamento foram interrompidas.",
  pausedStopped_other: "Agentes pausados. {{count}} respostas em andamento foram interrompidas.",
  paused: "Agentes pausados. Nada novo começa até você retomar.",
  changeError: "Não foi possível mudar seus agentes. Tente de novo.",
  banner:
    "Seus agentes estão pausados. Nada novo começa, e rotinas e mensagens esperam até você retomar.",
} satisfies Catalog<typeof en>;

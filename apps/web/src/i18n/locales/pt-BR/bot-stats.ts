import type { Catalog } from "../../catalog";
import type { botStats as en } from "../en/bot-stats";

export const botStats = {
  title: "Estatísticas",
  tiles: {
    routines: "Rotinas",
    calls: "Chamadas",
    tokens: "Tokens",
    messages: "Mensagens",
    openTasks: "Tarefas abertas",
    paused_one: "{{formatted}} pausada",
    paused_many: "{{formatted}} pausadas",
    paused_other: "{{formatted}} pausadas",
    toolCalls_one: "{{formatted}} uso de ferramenta",
    toolCalls_many: "{{formatted}} usos de ferramentas",
    toolCalls_other: "{{formatted}} usos de ferramentas",
    output: "{{value}} de saída",
    notReported: "não informado",
    received_one: "{{formatted}} recebida",
    received_many: "{{formatted}} recebidas",
    received_other: "{{formatted}} recebidas",
    done_one: "{{formatted}} concluída",
    done_many: "{{formatted}} concluídas",
    done_other: "{{formatted}} concluídas",
  },
  tokens: {
    notReported:
      "Os tokens das chamadas deste bot não são informados. Só o Claude Code os informa.",
    usage: "Uso de tokens",
    title: "Tokens",
    summary: "{{total}} tokens: {{parts}}",
    input: "Entrada nova",
    cacheRead: "Leitura de cache",
    cacheWrite: "Escrita de cache",
    output: "Saída",
    perCall: "{{value}} por chamada",
    reported_one: "{{reported}} de {{formatted}} chamada informada",
    reported_many: "{{reported}} de {{formatted}} chamadas informadas",
    reported_other: "{{reported}} de {{formatted}} chamadas informadas",
  },
  chart: {
    calls: "Chamadas",
    messagesSent: "Mensagens enviadas",
    routineRuns: "Execuções de rotinas",
    title: "Últimos 30 dias, por dia",
    empty: "Nenhuma chamada, mensagem ou execução de rotina nos últimos 30 dias.",
  },
} satisfies Catalog<typeof en>;

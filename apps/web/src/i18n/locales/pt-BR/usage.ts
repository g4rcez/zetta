import type { Catalog } from "../../catalog";
import type { usage as en } from "../en/usage";

export const usage = {
  page: {
    title: "Uso",
    lede: "Quantos tokens os seus bots usaram. Os dias são contados em UTC.",
    ledeAll:
      "Quantos tokens os bots de todas as pessoas deste workspace usaram. Os dias são contados em UTC.",
    error: "Não foi possível ler o uso.",
    export: "Exportar CSV",
  },
  scope: {
    label: "Uso de quem",
    mine: "Meu",
    all: "Todos",
  },
  period: {
    label: "Período",
    "7d": "7 dias",
    "30d": "30 dias",
    "90d": "90 dias",
    "12m": "12 meses",
  },
  bars: {
    label: "Uma barra por",
    day: "Dia",
    week: "Semana",
    month: "Mês",
  },
  group: {
    label: "Agrupar por",
    bot: "Bot",
    model: "Modelo",
    person: "Pessoa",
  },
  tokens: {
    total: "Total de tokens",
    input: "Entrada",
    output: "Saída",
    cacheRead: "Leitura de cache",
    cacheWrite: "Escrita de cache",
    runs_one: "{{formatted}} execução",
    runs_many: "{{formatted}} execuções",
    runs_other: "{{formatted}} execuções",
    share: "{{value}} do total",
  },
  chart: {
    day: "Tokens por dia",
    week: "Tokens por semana",
    month: "Tokens por mês",
    weekOf: "Semana de {{date}}",
  },
  cost: {
    total: "Custo",
    column: "Custo",
    runs_one: "{{count}} execução informou custo",
    runs_many: "{{formatted}} execuções informaram custo",
    runs_other: "{{formatted}} execuções informaram custo",
    note: "Só o Claude Code informa custo; execuções de outros motores são contadas, mas não somam nada aqui. Em uma conta de assinatura, o custo é o que as mesmas execuções custariam com uma chave de API.",
  },
  table: {
    bot: "Por bot",
    model: "Por modelo",
    person: "Por pessoa",
    name: "Nome",
    runs: "Execuções",
    total: "Total",
    empty: "Nenhum bot executou neste período.",
    top_one: "Só a maior linha está na lista.",
    top_many: "Só as {{formatted}} maiores linhas estão na lista.",
    top_other: "Só as {{formatted}} maiores linhas estão na lista.",
    noBot: "Sem bot",
    removedBot: "Bot removido",
    removedPerson: "Pessoa removida",
    learning: "Aprendizado em segundo plano",
    unknownEngine: "Motor desconhecido",
    defaultModel: "modelo padrão",
    modelNote:
      "Uma execução registra o motor, não o modelo. O modelo mostrado é o que o bot usa agora.",
  },
  reported: {
    none: "Os motores usados neste período não informam tokens, então só as execuções são contadas.",
    some_one:
      "Os tokens vêm de {{reported}} de {{formatted}} execução: alguns motores não os informam.",
    some_many:
      "Os tokens vêm de {{reported}} de {{formatted}} execuções: alguns motores não os informam.",
    some_other:
      "Os tokens vêm de {{reported}} de {{formatted}} execuções: alguns motores não os informam.",
  },
} satisfies Catalog<typeof en>;

import type { Catalog } from "../../catalog";
import type { dashboard as en } from "../en/dashboard";

export const dashboard = {
  greeting: {
    morning: "Bom dia",
    afternoon: "Boa tarde",
    evening: "Boa noite",
  },
  attention: {
    label: "Precisa da sua atenção",
    inbox_one: "{{count}} na sua caixa de entrada",
    inbox_many: "{{count}} na sua caixa de entrada",
    inbox_other: "{{count}} na sua caixa de entrada",
    tasks_one: "{{count}} tarefa aberta",
    tasks_many: "{{count}} tarefas abertas",
    tasks_other: "{{count}} tarefas abertas",
    discussions_one: "{{count}} discussão em andamento",
    discussions_many: "{{count}} discussões em andamento",
    discussions_other: "{{count}} discussões em andamento",
  },
  examples: {
    label: "Exemplos",
    title: "Comece com alguns exemplos",
    hide: "Ocultar exemplos",
    bot: {
      title: "Criar um bot especialista",
      hint: "Transforme um trabalho em um bot com memória própria",
      prompt: "Crie um bot especialista que ",
    },
    routine: {
      title: "Agendar uma rotina",
      hint: "Peça a um bot que faça algo em horários definidos",
      prompt: "Todo dia útil às 9h, ",
    },
    team: {
      title: "Montar uma equipe",
      hint: "Agrupe bots em torno de um objetivo",
      prompt: "Monte uma equipe que ",
    },
  },
  recent: {
    title: "Conversas recentes",
    untitled: "Nova conversa",
  },
  ask: "Pergunte a {{name}}…",
} satisfies Catalog<typeof en>;

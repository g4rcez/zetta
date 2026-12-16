import type { Catalog } from "../../catalog";
import type { catchUp as en } from "../en/catch-up";

export const catchUp = {
  page: {
    title: "Caixa de entrada",
    enableNotifications: "Ativar notificações no computador",
    loadError: "Não foi possível carregar sua caixa de entrada. Tente de novo.",
    actionError: "Não deu certo. Tente de novo.",
    stillNotFixed: "Ainda não foi resolvido. Termine a configuração acima e verifique de novo.",
    leaving: "Deixando como está por enquanto.",
    denying: "Negando isto.",
    undo: "Desfazer",
  },
  progress: {
    card: "Cartão {{position}} de {{total}}",
    lastOne: "Último",
    toGo_one: "Falta {{count}}",
    toGo_many: "Faltam {{count}}",
    toGo_other: "Faltam {{count}}",
    handled_one: "{{count}} resolvido nesta visita",
    handled_many: "{{count}} resolvidos nesta visita",
    handled_other: "{{count}} resolvidos nesta visita",
  },
  empty: {
    title: "Nada está esperando por você",
    cleared_one:
      "Você resolveu {{count}} item da sua caixa de entrada. Novos aparecem aqui quando um bot precisa de uma resposta ou de uma aprovação.",
    cleared_many:
      "Você resolveu {{count}} itens da sua caixa de entrada. Novos aparecem aqui quando um bot precisa de uma resposta ou de uma aprovação.",
    cleared_other:
      "Você resolveu {{count}} itens da sua caixa de entrada. Novos aparecem aqui quando um bot precisa de uma resposta ou de uma aprovação.",
    quiet:
      "Nenhum bot está esperando por você. Quando algum precisar de uma resposta ou de uma aprovação, aparece aqui.",
    updates: "Ver suas novidades",
  },
  filter: {
    onlyBot: "Só o que {{name}} pediu.",
    oneBot: "um bot",
    showAll: "Mostrar tudo",
  },
  card: {
    waiting_one: "{{count}} aguardando",
    waiting_many: "{{count}} aguardando",
    waiting_other: "{{count}} aguardando",
    skip: "Pular por enquanto",
    now: "Não pode esperar",
    happened_one: "Aconteceu {{count}} vez",
    happened_many: "Aconteceu {{count}} vezes",
    happened_other: "Aconteceu {{count}} vezes",
    setUp: "Configurar {{plugin}}",
    write: "Escreva uma mensagem",
    openPlugin: "Abrir o plugin",
    showSetUp: "Configurar o plugin",
    hideSetUp: "Ocultar a configuração",
    openPluginPage: "Abrir a página do plugin",
    openChat: "Abrir na conversa",
    suggestedText: "O texto que aceitar vai gravar",
    placeholder: {
      room: "O que deve ser feito agora? Digite @ para mencionar um bot.",
      request: "Sua resposta ao pedido",
      optional: "Sua resposta (opcional)",
    },
  },
  work: {
    lastChange: "Última mudança: {{when}}",
    steps_one: "{{done}} de {{count}} etapa concluída",
    steps_many: "{{done}} de {{count}} etapas concluídas",
    steps_other: "{{done}} de {{count}} etapas concluídas",
    lastNote: "Última nota: {{note}}",
    earlier: "O que você escolheu antes",
    inAFewSeconds: "{{label}}: em alguns segundos.",
    whoGetsIt: "Quem fica com ela",
    botCandidate: "{{name}} (bot)",
    back: "Voltar",
    options: "O que você pode fazer",
    writeFirst: "Escreva uma mensagem primeiro.",
    pickFirst: "Escolha primeiro quem fica com a tarefa.",
    openTask: "Abrir a tarefa",
    placeholder: {
      tell: "O que deve ser feito? Diga com suas palavras.",
      blocked: "O que está atrapalhando?",
      reply: "Sua resposta",
    },
  },
} satisfies Catalog<typeof en>;

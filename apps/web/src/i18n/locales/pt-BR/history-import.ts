import type { Catalog } from "../../catalog";
import type { historyImport as en } from "../en/history-import";

export const historyImport = {
  section: {
    title: "Histórico de conversas",
    description:
      "Traga para a Zetta as conversas que você teve com outro assistente, como conversas com um dos seus bots.",
    open: "Importar histórico de conversas",
  },
  page: {
    title: "Importar histórico de conversas",
    intro:
      "Envie o arquivo de exportação do seu outro assistente. Cada conversa dele vira uma conversa com o bot que você escolher, com o título, as mensagens e as datas.",
    preferences: "Preferências",
    breadcrumb: "Trilha de navegação",
  },
  form: {
    label: "Importar histórico de conversas",
    bot: "Bot que recebe as conversas",
    botPlaceholder: "Escolha um bot",
    file: "Arquivo de exportação",
    fileIdle:
      "Solte o arquivo de exportação aqui, ou clique para escolher (.zip ou conversations.json).",
    fileHelp:
      "Só as conversas são lidas. Imagens, arquivos e o que o outro assistente lembrava sobre você não são importados.",
    again:
      "Você pode importar o mesmo arquivo de novo: as conversas que já estão aqui não são adicionadas outra vez.",
    submit: "Importar",
    importing: "Importando…",
    importingPart: "Importando parte {{part}} de {{of}}…",
    chooseBot: "Escolha o bot que recebe as conversas.",
    chooseFile: "Escolha primeiro o arquivo de exportação.",
  },
  result: {
    title: "Importação concluída",
    imported: "Conversas importadas",
    alreadyThere: "Já estavam aqui",
    skipped: "Conversas ignoradas",
    messages: "Mensagens importadas",
    messagesSkipped: "Mensagens deixadas de fora",
    skippedHelp:
      "Uma conversa é ignorada quando não tem texto, não é uma conversa ou passa de um limite. Uma mensagem fica de fora quando é longa demais ou a conversa tem mensagens demais.",
    openChats: "Abrir as conversas com este bot",
  },
  error: {
    unreadable:
      "Não foi possível abrir este arquivo compactado. Ele pode estar danificado ou protegido.",
    noConversationsFile: "Este arquivo compactado não tem o arquivo de conversas.",
    notJson: "Não foi possível ler o arquivo de conversas.",
    unknownFormat:
      "Este arquivo não é uma exportação de histórico de conversas que a Zetta consegue ler.",
    tooLarge: "Este arquivo é grande demais para importar.",
    emptyFile: "Este arquivo está vazio.",
    botUnavailable: "Esse bot não está mais disponível.",
  },
} satisfies Catalog<typeof en>;

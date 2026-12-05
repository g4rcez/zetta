import type { Catalog } from "../../catalog";
import type { commandPalette as en } from "../en/command-palette";

export const commandPalette = {
  groups: {
    results: "Resultados da busca",
    search: "Busca",
    goTo: "Ir para",
    agents: "Agentes",
    studio: "Studio",
    create: "Criar",
    bots: "Bots",
    recent: "Conversas recentes",
    appearance: "Aparência",
  },
  commands: {
    seeAll: 'Ver todos os resultados de "{{query}}"',
    newChatWith: "Nova conversa com {{name}}",
    newBot: "Novo bot",
    chatWith: "Conversar com {{name}}",
    untitled: "Conversa sem título",
    toggleTheme: "Alternar tema",
    lightTheme: "Tema claro",
    darkTheme: "Tema escuro",
    systemTheme: "Tema do sistema",
  },
  empty: "Nenhum comando encontrado",
  keywords: {
    goTo: "ir abrir página",
    agents: "pausar parar retomar agentes tudo interromper",
    newChat: "nova conversa mensagem rascunho",
    newBot: "criar agente assistente configuração",
    conversation: "conversa",
    toggleTheme: "escuro claro modo aparência",
    theme: "aparência modo",
    systemTheme: "aparência modo automático",
  },
} satisfies Catalog<typeof en>;

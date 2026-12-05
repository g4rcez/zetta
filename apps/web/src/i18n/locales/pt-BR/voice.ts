import type { Catalog } from "../../catalog";
import type { voice as en } from "../en/voice";

export const voice = {
  title: "Voz",
  listen: {
    action: "Ouvir",
    stop: "Parar de ouvir",
    failed: "Não foi possível ler a mensagem.",
    failedAloud: "Não foi possível ler a mensagem em voz alta.",
    audioFailed: "Não foi possível tocar o áudio.",
    deviceCannot: "Este dispositivo não consegue falar a mensagem.",
  },
  sample: { play: "Ouvir a voz", preparing: "Preparando o áudio", stop: "Parar" },
  setting: {
    off: "A conversão de texto em voz está desligada. Um administrador a liga no Studio, e então cada bot pode ter uma voz aqui.",
    deviceDefault: "Voz padrão deste dispositivo",
    search: "Buscar uma voz ou um idioma",
    noMatch: "Nenhuma voz corresponde",
    deviceHint:
      "Usada quando você pressiona Ouvir em uma mensagem de {{name}} e nas ligações de voz. As vozes do navegador mudam de um dispositivo para outro, então esta escolha fica neste dispositivo. Deixe no padrão para usar a voz do próprio dispositivo.",
    installationVoice: "{{voice}} (a voz da instalação)",
    providerDefault: "A voz padrão do provedor",
    language: "Idioma",
    languageExample: "Por exemplo, pt-BR. Vazio: o idioma da ligação",
    serverHint:
      "Usada quando você pressiona Ouvir em uma mensagem de {{name}}, nas ligações de voz e depois no telefone. Ela é salva com o bot. Deixe vazio para usar a voz escolhida no Studio.",
    ownerOnly: "Só o dono pode mudar isto.",
    save: "Salvar voz",
    saved: "Voz salva.",
  },
  call: {
    region: "Ligação de voz",
    end: "Encerrar a ligação de voz",
    talkWith: "Falar com {{name}} por voz",
    talk: "Falar por voz",
    connecting: "Conectando…",
    listening: "Ouvindo",
    thinking: "Pensando",
    speaking: "Falando",
    muted: ", microfone silenciado",
    mute: "Silenciar",
    unmute: "Ativar microfone",
    hangUp: "Encerrar ligação",
    startAgain: "Começar de novo",
    youSaid: "Você disse:",
    wentWrong: "Algo deu errado na ligação.",
  },
  notice: {
    micDenied:
      "A Zetta não consegue usar o microfone. Permita o acesso para este site (o ícone à esquerda da barra de endereço, depois Microfone: Permitir) e comece de novo.",
    micMissing: "Nenhum microfone foi encontrado. Conecte ou ligue um e comece de novo.",
    micUnsupported:
      "Este navegador não consegue capturar áudio para uma ligação. Use uma versão atual do Chrome, Edge, Firefox ou Safari, com HTTPS.",
    micFailed: "Não foi possível iniciar o microfone. Verifique se nenhum outro app está usando-o.",
    refused: "Não foi possível iniciar a ligação.",
    connectionLost: "A conexão com a ligação caiu. Comece de novo quando quiser.",
    linkExpired: "Não foi possível abrir a ligação porque o link expirou. Comece de novo.",
    replaced:
      "Esta ligação foi encerrada porque você iniciou outra em outra aba ou em outro dispositivo.",
    timeLimit: "A ligação atingiu o limite de 30 minutos. Comece outra para continuar falando.",
    idle: "A ligação terminou após 2 minutos de silêncio.",
    serverError: "A ligação parou por causa de um problema no servidor. Comece de novo.",
    restart: "O servidor reiniciou, então a ligação terminou. Comece de novo.",
    hangup: "A ligação terminou.",
  },
} satisfies Catalog<typeof en>;

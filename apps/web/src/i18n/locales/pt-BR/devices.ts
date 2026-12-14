import type { Catalog } from "../../catalog";
import type { devices as en } from "../en/devices";

export const devices = {
  page: {
    title: "Seus dispositivos",
    intro:
      "Onde você está conectado, quais deles estão online agora e os computadores que seu celular e seus bots alcançam.",
  },
  signedIn: {
    title: "Conectados",
    description:
      "Todo navegador, celular e app conectado à sua conta. Saia de um e ele precisará entrar de novo.",
    loadError: "Não foi possível carregar seus dispositivos.",
    list: "Dispositivos conectados à sua conta",
    thisDevice: "Este dispositivo",
    online: "Online agora",
    offline: "Offline",
    lastActive: "Última atividade {{when}}",
    unknownAddress: "Endereço desconhecido",
    signedIn: "Conectado {{when}}",
    signOut: "Sair",
    signOutQuestion: "Sair deste dispositivo? Será preciso entrar de novo nele.",
    signedOut: "Você saiu daquele dispositivo.",
    signOutError: "Não foi possível sair daquele dispositivo. Tente de novo.",
    signOutOthers: "Sair de todos os outros",
    signOutOthersQuestion:
      "Sair de todos os outros dispositivos? Será preciso entrar de novo neles.",
    othersSignedOut: "Você saiu de todos os outros dispositivos.",
    othersError: "Não foi possível sair dos outros dispositivos. Tente de novo.",
  },
  client: {
    browser: "Navegador",
    desktop_app: "App Zetta para desktop",
    mobile_app: "App Zetta do celular",
    paired_phone: "Celular pareado por QR code",
  },
  form: {
    phone: "Celular",
    tablet: "Tablet",
    computer: "Computador",
    unknown: "Dispositivo",
  },
  run: {
    title: "Rodar um comando",
    intro:
      "Rode um comando a partir deste dispositivo, em um dos seus computadores ou no ambiente isolado do servidor. Você vê o que ele imprime enquanto imprime.",
    back: "Seus dispositivos",
    open: "Rodar um comando",
    target: "Onde rodar",
    command: "Comando",
    commandPlaceholder: "ls -la ~/Documents",
    run: "Rodar",
    runAnyway: "Rodar mesmo assim",
    stop: "Parar",
    server: "Este servidor (ambiente isolado)",
    offline: "offline",
    needsSwitch: "não permitido no app para desktop",
    serverNote:
      "Roda em um ambiente isolado no servidor, não nos arquivos dele. O que ele imprime aparece quando o comando termina.",
    computerNote:
      "Roda em {{name}}, como você, na sua pasta pessoal. O que ele imprime aparece enquanto imprime.",
    blocked: {
      loading: "Procurando seus computadores…",
      missing: "Esse computador não está mais pareado. Escolha outro lugar.",
      offline: "Esse computador não está conectado agora.",
      off: "Esse computador não aceita comandos dos seus outros dispositivos. Ligue “Deixar meus outros dispositivos responderem” no app para desktop.",
    },
    guarded: "Este comando usa {{words}}, que pode apagar arquivos, usar root ou enviar e-mail.",
    guardedQuestion: "Rodar mesmo assim? Ele pode apagar arquivos ou alterar o computador.",
    startError: "Não foi possível iniciar o comando.",
    stopError: "Não foi possível parar o comando.",
    output: {
      label: "Saída",
      waiting: "Esperando a saída…",
      none: "Sem saída.",
      unavailable: "A saída não está mais disponível.",
      status: {
        connecting: "Conectando",
        live: "Ao vivo, não salva",
        ended: "Terminou, não salva",
        unavailable: "Indisponível",
      },
    },
    end: {
      done: "Terminou com código de saída {{code}}.",
      cancelled: "Você parou o comando.",
      stopped: "Ele foi parado antes de terminar.",
      refused_off: "O computador não aceita comandos dos seus outros dispositivos.",
      refused_needs_confirm: "O computador pede uma confirmação antes.",
      refused_busy: "O computador já está rodando todos os comandos que aceita.",
      unreachable: "O computador saiu do ar antes de terminar.",
      failed: "Não foi possível rodar o comando.",
      truncated: "O que ele imprimiu foi cortado.",
    },
  },
  placement: {
    title: "Onde roda",
    description: "No servidor, ou em um dos seus computadores.",
    runsOn: "Roda em",
    server: "O servidor",
    needsSwitch: "não permitido no app para computador",
    gone: "Um computador que não está mais disponível",
    savedServer: "Este bot voltou a rodar no servidor.",
    savedComputer: "Este bot agora roda em {{name}}.",
    serverNote: "Roda no servidor, como sempre.",
    computerNote:
      "O Claude Code roda em {{name}}, numa pasta só dele, com o seu login lá. Ele não tem pasta de skills, pasta de código nem imagens lá, e não consegue rodar comandos nem alterar arquivos naquele computador.",
    offlineNote:
      "{{name}} não está conectado agora. Até estar, este bot não consegue responder. Ele não passa para o servidor sozinho.",
    offNote:
      "{{name}} não deixa seus bots rodarem lá. Ative “Deixar meus bots rodarem aqui” no app para computador. Até lá este bot não consegue responder.",
    goneNote:
      "O computador dele foi removido ou não está mais compartilhado com este bot. Escolha outro lugar. Até lá este bot não consegue responder.",
    shareFirst: "Só aparecem computadores compartilhados com este bot.",
    openComputers: "Compartilhar um computador com ele",
  },
  screen: {
    title: "Tela de {{name}}",
    intro:
      "Uma imagem da tela do computador, renovada a cada um ou dois segundos enquanto esta página está aberta.",
    thisComputer: "este computador",
    alt: "A tela de {{name}}",
    pause: "Pausar",
    resume: "Continuar",
    refresh: "Atualizar agora",
    fullSize: "Tamanho real",
    fitScreen: "Ajustar à tela",
    loading: "Tirando uma foto…",
    live: "Ao vivo",
    paused: "Pausado",
    viewOnly: "Somente visualização. Nada que você faz aqui clica ou digita naquele computador.",
    failure: {
      DENIED:
        "Esse computador não deixa seus outros dispositivos entrarem. Ative “Deixar meus outros dispositivos responderem” no app para computador.",
      UNREACHABLE: "Esse computador não está conectado agora.",
      UNSUPPORTED: "Esse computador não consegue mostrar a tela.",
      UNAVAILABLE:
        "Não foi possível capturar a tela. Permita o app em Gravação de Tela nas configurações de privacidade do computador.",
      OTHER: "Não foi possível obter a imagem. Tentando de novo.",
    },
  },
  computers: {
    title: "Computadores",
    description: "Computadores com o app Zetta para desktop conectados a este servidor.",
    empty:
      "Nenhum computador conectado ainda. Abra o app Zetta para desktop, entre neste servidor e ligue o compartilhamento dele.",
  },
} satisfies Catalog<typeof en>;

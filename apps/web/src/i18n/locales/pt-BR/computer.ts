import type { Catalog } from "../../catalog";
import type { computer as en } from "../en/computer";

export const computer = {
  use: "Uso do computador",
  mode: {
    off: "Desativado",
    browser: "Só o navegador",
    desktop: "Navegador + área de trabalho",
  },
  help: {
    off: "Este bot não pode abrir páginas nem controlar uma área de trabalho.",
    browser:
      "Este bot pode abrir páginas públicas, lê-las e clicar ou digitar no seu navegador privado. Nos logins, ele para e pede que você assuma o controle.",
    desktop:
      "Também permite que o bot use sua área de trabalho Linux privada. Tudo roda na sua própria sessão isolada, nunca na de outra pessoa.",
  },
  turnedOff: "O uso do computador está desativado.",
  saved: "Uso do computador salvo.",
  noDesktop: "A área de trabalho não está disponível nesta instalação.",
  activity: {
    theBot: "O bot",
    label: "Uso do computador por {{name}}",
    youControl: "Você está controlando o navegador. {{name}} está em pausa.",
    using: "{{name}} está usando o navegador",
    usingAt: "{{name}} está usando o navegador: {{url}}",
    hideLive: "Ocultar visão ao vivo",
    watchLive: "Ver ao vivo",
    handBack: "Devolver",
    takeOver: "Assumir o controle",
    liveView: "Visão ao vivo do navegador",
  },
  connect: "Conectar ao computador de {{name}}",
  copies: {
    title: "Cópias salvas",
    help: "Uma vez por dia o Zetta salva os logins do navegador deste bot, e a pasta de trabalho compartilhada uma vez para todos os seus bots que a usam. As últimas 7 de cada uma são guardadas. Escolha o que restaurar: o estado atual é salvo antes, e os bots envolvidos esperam até terminar.",
    empty: "Nenhuma cópia salva ainda. A primeira é salva em até um dia.",
    loading: "Carregando cópias salvas…",
    refreshFailed: "Não foi possível atualizar a lista. Mostrando a última.",
    signIns: {
      title: "Logins do navegador de {{name}}",
      help: "O perfil do navegador só deste bot.",
    },
    shared: {
      title: "Arquivos compartilhados",
      help: "Uma pasta de trabalho para todos os bots do dono com acesso a código.",
    },
    none: "Nenhuma cópia ainda.",
    leave: "Deixar como está",
    absent: "não havia nada na época",
    older: "cópia antiga, salva com este bot",
    affects: "Restaurar os arquivos compartilhados também os volta para: {{bots}}.",
    affectsElsewhere_one: "Também afeta {{count}} bot em outro workspace.",
    affectsElsewhere_many: "Também afeta {{count}} de bots em outros workspaces.",
    affectsElsewhere_other: "Também afeta {{count}} bots em outros workspaces.",
    filesOwnerOnly:
      "A pasta de trabalho compartilhada é do dono do bot, e só ele pode restaurá-la. Você pode restaurar os logins do navegador deste bot.",
    affectsNobody: "Nenhum outro bot usa esta pasta agora.",
    kind: {
      daily: "Cópia diária",
      before_restore: "Salva antes de uma restauração",
    },
    restore: "Restaurar",
    restoreQuestion: {
      profile:
        "Voltar os logins do navegador de {{name}} para {{date}}? Os arquivos ficam como estão.",
      files:
        "Voltar os arquivos compartilhados para {{date}}? Os logins do navegador ficam como estão.",
      both: "Voltar os logins do navegador de {{name}} para {{profile}} e os arquivos compartilhados para {{files}}?",
    },
    restoring: "Restaurando… os bots envolvidos esperam até terminar.",
    started: "Restauração iniciada.",
    done: {
      profile: "Logins do navegador restaurados para a cópia de {{date}}.",
      files: "Arquivos compartilhados restaurados para a cópia de {{date}}.",
      both: "Logins do navegador restaurados para a cópia de {{profile}} e arquivos compartilhados para a cópia de {{files}}.",
    },
    failed: {
      safety_copy_skipped:
        "Não restaurado: o estado atual não pôde ser salvo antes (passa do limite de tamanho, ou o navegador continuou aberto). Nada mudou.",
      unsafe_archive: "Não restaurado: a cópia tem caminhos fora da pasta do bot. Nada mudou.",
      failed: "Não restaurado: algo deu errado. Nada mudou.",
    },
    skipped: {
      over_cap: "A última cópia não foi salva: é maior que o limite de tamanho das cópias salvas.",
      restoring: "A última cópia não foi salva: uma restauração estava em andamento.",
      browser_open: "A última cópia não foi salva: o navegador estava aberto.",
      failed: "A última cópia não pôde ser salva.",
    },
  },
} satisfies Catalog<typeof en>;

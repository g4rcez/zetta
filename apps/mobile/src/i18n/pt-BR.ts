import type { Catalog } from "./catalog";
import type { en } from "./en";

export const ptBR: Catalog<typeof en> = {
  page: {
    title: "Zetta",
    intro: "Escolha um servidor ou adicione o seu.",
    servers: "Servidores",
    empty:
      "Nenhum servidor ainda. Leia o código nas preferências do Zetta ou digite o endereço do seu servidor.",
    address: "Endereço do servidor",
    addressPlaceholder: "zetta.exemplo.com",
    add: "Adicionar servidor",
    scan: "Ler um código",
    scanHint: "No computador: Preferências e depois “Entrar no celular”.",
  },
  boot: {
    slow: "{{server}} está demorando para responder.",
    servers: "Mostrar servidores",
  },
  server: {
    open: "Abrir",
    remove: "Remover",
    confirmRemove: "Confirmar remoção",
    sharesCookies: "{{others}} está no mesmo endereço. Entrar em um faz você sair do outro.",
  },
  add: {
    checking: "Verificando {{address}}...",
    added: "{{server}} foi adicionado.",
    invalid: "Isso não é um endereço. Digite algo como zetta.exemplo.com.",
    notSecure: "O app do celular precisa de um servidor com https. Este endereço é http simples.",
    unreachable: "Esse endereço não respondeu. Confira o endereço e a sua conexão.",
    notZetta: "Esse endereço responde, mas não é um servidor Zetta.",
    newer: "Esse servidor é mais novo que este app. Atualize o app.",
    tooMany: "A lista está cheia. Remova um servidor antes.",
  },
  scan: {
    notPairing: "Esse código não é um código de entrada do Zetta.",
    opening: "Entrando em {{server}}...",
    noCamera:
      "A câmera não está disponível. Libere nas configurações do celular ou digite o endereço.",
  },
  lock: {
    title: "Bloqueio",
    face: "Pedir meu rosto quando o app abrir",
    fingerprint: "Pedir minha digital quando o app abrir",
    passcode: "Pedir a senha do celular quando o app abrir",
    none: "Configure rosto, digital ou senha neste celular para bloquear o app.",
  },
  share: {
    waiting: "Escolha o servidor para enviar.",
    files_one: "{{count}} arquivo",
    files_many: "{{count}} arquivos",
    files_other: "{{count}} arquivos",
    discard: "Descartar",
  },
  failed: "Algo deu errado. Tente de novo.",
};

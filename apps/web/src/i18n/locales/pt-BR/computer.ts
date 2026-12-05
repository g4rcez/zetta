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
} satisfies Catalog<typeof en>;

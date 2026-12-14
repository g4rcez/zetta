import type { Catalog } from "../../catalog";
import type { share as en } from "../en/share";

export const share = {
  title: "Compartilhar no Zetta",
  intro: "Escolha para onde isto vai. Você ainda pode alterar antes de enviar.",
  reading: "Buscando o que você compartilhou…",
  nothing: "Não há nada esperando para ser compartilhado.",
  toChat: "Ir para o chat",
  shared: "O que você compartilhou",
  files_one: "{{count}} arquivo",
  files_many: "{{count}} arquivos",
  files_other: "{{count}} arquivos",
  filter: "Encontrar um bot ou uma sala",
  bots: "Bots",
  rooms: "Salas",
  noMatch: "Nenhum bot ou sala corresponde.",
} satisfies Catalog<typeof en>;

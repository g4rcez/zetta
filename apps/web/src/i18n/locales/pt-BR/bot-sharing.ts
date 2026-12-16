import type { Catalog } from "../../catalog";
import type { botSharing as en } from "../en/bot-sharing";

export const botSharing = {
  title: "Quem pode usar",
  description:
    "Escolha quem do seu workspace pode encontrar este bot e conversar com ele. Só o dono o edita.",
  choice: {
    label: "Quem pode usar este bot",
    private: "Só eu",
    privateHint: "Bom para rascunhos e ajudantes pessoais.",
    people: "Pessoas específicas",
    peopleHint: "Você escolhe as pessoas do workspace que podem usá-lo.",
    team: "Todos do workspace",
    teamHint: "Colegas podem encontrá-lo e conversar com ele.",
  },
  picker: {
    legend: "Pessoas que podem usar",
    find: "Buscar uma pessoa",
    nobody: "Ainda não há mais ninguém neste workspace.",
    count: "{{count}} de {{max}} pessoas escolhidas",
  },
  readOnly: {
    private: "Este bot é privado do dono.",
    people: "Este bot é compartilhado com algumas pessoas do workspace. Só o dono pode mudar quem.",
    team: "Este bot é compartilhado com todos do workspace. Só o dono pode mudar isso.",
  },
  adminNote:
    "Você altera isto como administrador. Só é possível mudar com quem o bot é compartilhado, nada mais sobre ele.",
  save: "Salvar",
  accounts: {
    title: "A conta de quem elas usam",
    change: "Você muda isto nos plugins do bot.",
  },
  saved: "Compartilhamento salvo.",
  review: {
    people_one: "{{count}} pessoa",
    people_many: "{{count}} pessoas",
    people_other: "{{count}} pessoas",
  },
} as const satisfies Catalog<typeof en>;

import type { Catalog } from "../../catalog";
import type { people as en } from "../en/people";

export const people = {
  card: {
    label: "Perfil de {{name}}",
    loadError: "Não foi possível carregar este perfil.",
    empty: "Nada mais escrito ainda.",
  },
  department: "Departamento",
  about: "Sobre",
  contact: "Contato",
  page: {
    title: "Pessoas",
    intro:
      "Quem está nesta instalação e o que faz. Escreva suas informações em <preferences>Preferências</preferences>.",
    find: "Encontrar uma pessoa",
    search: "Buscar",
    searchPlaceholder: "nome, cargo ou departamento",
    loadError: "Não foi possível carregar as pessoas.",
    noMatch: "Ninguém corresponde a essa busca.",
    nobody: "Ninguém entrou ainda.",
  },
} satisfies Catalog<typeof en>;

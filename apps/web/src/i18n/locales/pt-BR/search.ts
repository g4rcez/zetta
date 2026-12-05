import type { Catalog } from "../../catalog";
import type { search as en } from "../en/search";

export const search = {
  title: "Busca",
  placeholder: "Buscar conversas, mensagens, memória, tarefas e artefatos",
  empty: "Nada encontrado.",
  kind: {
    conversation: "Conversa",
    message: "Mensagem",
    memory: "Memória",
    artifact: "Artefato",
    task: "Tarefa",
  },
} satisfies Catalog<typeof en>;

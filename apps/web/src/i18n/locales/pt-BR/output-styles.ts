import type { Catalog } from "../../catalog";
import type { outputStyles as en } from "../en/output-styles";

export const outputStyles = {
  custom: "Estilo personalizado",
  builtin: {
    default: {
      name: "Padrão",
      description: "Conclui as tarefas com eficiência e responde de forma concisa.",
    },
    proactive: {
      name: "Proativo",
      description: "Age na hora, interrompe pouco e prefere agir a planejar.",
    },
    concise: {
      name: "Conciso",
      description:
        "Responde em poucas palavras, começando pelo resultado, sem preâmbulo nem narração.",
    },
    explanatory: {
      name: "Explicativo",
      description: "Explica suas escolhas e os padrões que segue na área.",
    },
    learning: {
      name: "Aprendizado",
      description: "Faz pausas e pede que você faça pequenas partes do trabalho para praticar.",
    },
  },
  picker: {
    loading: "Carregando estilos…",
    builtIn: "Nativos",
    mine: "Meus estilos",
    shared: "Compartilhados comigo",
    sharedWithEveryone: "Compartilhado com todos daqui.",
    sharedBy: "Compartilhado por {{name}}.",
    missing:
      "O estilo que este bot usa foi removido ou não é mais compartilhado com você, então o bot escreve no estilo Padrão.",
    switchToDefault: "Mudar para Padrão",
  },
} satisfies Catalog<typeof en>;

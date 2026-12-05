import type { Catalog } from "../../catalog";
import type { claude as en } from "../en/claude";

export const claude = {
  title: "Configurações do agente",
  otherHarness:
    "Estas configurações valem quando este bot usa o motor Claude Code ou Hermes. Mude o motor em Geral para usá-las.",
  loading: "Carregando...",
  permissions: {
    label: "Permissões do agente",
    budgetError: "Informe o orçamento em dólares, por exemplo 2.50.",
    saved: "Configurações salvas.",
    preset: "O que ele pode fazer com código?",
    hostOnly:
      "Este servidor roda comandos no próprio host, então por enquanto só arquivos e git são permitidos.",
    codeOff:
      "O acesso a código está desativado para este bot (veja Acesso a código), então estas permissões só valem depois que você ativar.",
    allowToolsets: "Ativar também estes conjuntos de ferramentas",
    allow: "Permitir também",
    onePerLine: "Um por linha.",
    toolsetsInContainer:
      "Qualquer conjunto de ferramentas funciona, porque cada execução roda dentro de um contêiner.",
    toolsetsOnHost:
      "Sem contêineres, só conjuntos inofensivos (web, vision, skills, todo...) são ativados.",
    rulesInContainer:
      "Qualquer ferramenta ou padrão de comando funciona, porque cada execução roda dentro de um contêiner.",
    rulesOnHost:
      "Sem contêineres, só ferramentas simples (WebFetch, WebSearch...) e comandos git são aceitos.",
    denyToolsets: "Sempre desativar estes conjuntos de ferramentas",
    deny: "Nunca permitir",
    denyNote:
      "Sempre prevalece sobre tudo acima e vale também quando o acesso a código está desativado.",
    extraHermes: "Instruções extras para o Hermes",
    extraClaude: "Instruções extras para o Claude Code",
    thinking: "O nível de raciocínio fica em Geral.",
    budget: "Orçamento por execução (USD)",
    noLimit: "Sem limite",
    save: "Salvar configurações",
  },
  assets: {
    hermes:
      "O Hermes lê estas habilidades como parte do prompt, então mantenha-as curtas. Subagentes e orçamentos só funcionam com o Claude Code.",
    skillsFor: "Habilidades instaladas para {{name}}",
    agentsFor: "Subagentes instalados para {{name}}",
    addSkill: "Adicionar habilidade",
    addAgent: "Adicionar agente",
    noSkills:
      "Nenhuma habilidade ainda. Uma habilidade é um passo a passo que o bot lê quando o trabalho pede, como um checklist de lançamento.",
    noAgents:
      "Nenhum subagente ainda. Um subagente é um ajudante com instruções próprias para quem o bot pode passar trabalho, como um revisor de código.",
    off: "Desativado",
    isOn: "{{name}} está ativado",
    edit: "Editar {{name}}",
    removeQuestion: "Remover {{name}}?",
    removed: "{{name}} removido.",
    limit: "Os itens instalados são só deste bot. Até {{limit}} de cada tipo.",
    skillSaved: "Habilidade salva.",
    agentSaved: "Subagente salvo.",
  },
  dialog: {
    editSkillFor: "Editar habilidade de {{name}}",
    addSkillFor: "Adicionar habilidade a {{name}}",
    editAgentFor: "Editar subagente de {{name}}",
    addAgentFor: "Adicionar subagente a {{name}}",
    editSkill: "Editar habilidade",
    addSkill: "Adicionar habilidade",
    editAgent: "Editar subagente",
    addAgent: "Adicionar subagente",
    importSkill: "Importar de um arquivo SKILL.md",
    importAgent: "Importar de um arquivo .md de agente",
    paste: "Cole o arquivo",
    fill: "Preencher o formulário",
    keptSkill:
      "Só o nome, a descrição e as instruções são mantidos. Outras configurações do arquivo (ganchos, permissões) são ignoradas.",
    keptAgent:
      "Só o nome, a descrição, as ferramentas, o modelo e as instruções são mantidos. Outras configurações do arquivo (ganchos, permissões) são ignoradas.",
    name: "Nome",
    whenSkill: "Quando ela deve ser usada?",
    whenAgent: "Quando o bot deve passar trabalho para ele?",
    instructions: "Instruções",
    tools: "Ferramentas que ele pode usar",
    toolsPlaceholder: "Read, Grep (vazio = as mesmas do bot)",
    model: "Modelo",
    install: "Instalar",
  },
} satisfies Catalog<typeof en>;

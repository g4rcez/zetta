import type { Catalog } from "../../catalog";
import type { updates as en } from "../en/updates";

export const updates = {
  mark: "Atualização disponível",
  version: "Versão {{commit}} · {{date}}",
  versionUnknown: "Versão desconhecida",
  kind: {
    feat: "Novo",
    fix: "Corrigido",
    perf: "Mais rápido",
  },
  command: {
    copied: "Comando copiado.",
    copyError: "Não foi possível copiar. Selecione o comando e copie manualmente.",
    title: "Atualizar",
    description:
      "Rode isto no computador onde a Zetta está instalada. O comando baixa o código novo, mantém suas configurações e arquivos .env, recompila e reinicia a Zetta.",
    label: "Comando de atualização",
    note: "Instalou em outra pasta? Coloque <folder>ZETTA_DIR=/path/to/zetta</folder> antes de <shell>bash</shell>. A Zetta fica indisponível por um minuto enquanto recompila; nada do que você guardou é alterado.",
  },
  verdict: {
    behind: "Há uma versão mais nova. Mudanças publicadas até <when>{{date}}</when>.",
    current: "Está tudo atualizado. Não há nada mais novo publicado.",
    off: "A verificação de atualizações está desativada, então a Zetta não procura versões novas. Ative em Studio > Configurações do servidor.",
    noStamp:
      "Esta compilação não tem identificação de versão (não foi feita pelo instalador), então a Zetta não sabe se existe uma mais nova.",
    unread: "A Zetta ainda não conseguiu ler a lista de mudanças. Ela tenta de novo sozinha.",
  },
  check: {
    button: "Verificar atualizações",
    checking: "Verificando…",
    checkedAt: "Última verificação {{when}}.",
    never: "Ainda não verificou.",
    error: "Não foi possível verificar atualizações.",
  },
  update: {
    title: "Atualizar este servidor",
    description:
      "Baixa o código mais novo e recompila a Zetta do mesmo jeito que o instalador. Suas configurações, arquivos .env e dados são mantidos.",
    now: "Atualizar agora",
    question: "A Zetta reinicia e fica fora do ar por cerca de um minuto. Atualizar agora?",
    confirm: "Atualizar",
    running:
      "Atualizando. A Zetta reinicia e fica fora do ar por cerca de um minuto. Esta página continua verificando e avisa quando terminar.",
    restarting: "A Zetta está reiniciando. Esta página reconecta sozinha.",
    done: "Atualizada de {{from}} para {{to}}, {{when}}.",
    reloadHint: "Recarregue a página para usar a versão nova.",
    reload: "Recarregar",
    failed:
      "A última atualização não terminou ({{from}} para {{to}}, {{when}}). A versão antiga continua rodando. O registro está em {{file}}, no computador que roda a Zetta.",
    started: "Atualização iniciada.",
    error: "Não foi possível iniciar a atualização.",
    busy: "Já existe uma atualização em andamento.",
    absent: "O programa que atualiza este servidor não está rodando. Inicie com o comando abaixo.",
  },
  launcher: {
    absentTitle:
      "Este servidor não está rodando pelo programa zetta, então não consegue se atualizar sozinho.",
    absentBody:
      "Rode isto no computador onde a Zetta está instalada. O comando atualiza a Zetta e a inicia pelo programa zetta. Depois disso, esta página atualiza com um botão.",
    startHint:
      "Já instalou com este comando antes? Rode <start>zetta start</start> nesse computador e recarregue esta página. O programa volta sozinho depois de um reinício.",
    composeTitle:
      "O programa zetta não está rodando neste servidor, então ele não consegue se atualizar sozinho.",
    vpsTitle:
      "O atualizador deste servidor não está rodando, então ele não consegue se atualizar sozinho.",
    vpsBody:
      "Até ele rodar, atualize a partir do computador de onde você instalou. O comando instala a Zetta mais nova no servidor por SSH.",
    vpsStartHint:
      "No servidor, inicie o atualizador com <start>sudo systemctl start zetta-updater</start>. Um servidor preparado antes disso precisa primeiro de <bootstrap>zetta infra bootstrap</bootstrap> e depois de <deploy>zetta infra deploy</deploy>, a partir do seu computador. Depois disso, esta página atualiza com um botão.",
  },
  page: {
    title: "Atualização",
    keepCurrent: "Mantenha esta instalação atualizada.",
    adminOnly: "Só o administrador pode atualizar esta instalação.",
    versionError: "Não foi possível ler a versão deste servidor.",
    changed: "O que mudou desde a sua versão",
  },
} satisfies Catalog<typeof en>;

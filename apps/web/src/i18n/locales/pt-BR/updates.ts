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
      "A última atualização não terminou ({{from}} para {{to}}, {{when}}). A versão antiga continua rodando.",
    elapsed: "Em andamento há {{time}}.",
    stepsLabel: "Etapas da atualização",
    current: "Em andamento",
    started: "Atualização iniciada.",
    error: "Não foi possível iniciar a atualização.",
    busy: "Já existe uma atualização em andamento.",
    absent: "O programa que atualiza este servidor não está rodando. Inicie com o comando abaixo.",
  },
  step: {
    snapshot: "Salvando uma cópia dos seus dados",
    pull: "Baixando o código novo",
    installer: "Rodando o instalador",
    preflight: "Verificando o servidor",
    capacity: "Verificando a memória para a compilação",
    upload: "Enviando o código para o servidor",
    build: "Compilando a Zetta",
    prepare: "Preparando a versão",
    install: "Instalando o programa do servidor",
    backup: "Fazendo cópia do banco de dados e dos arquivos",
    migrate: "Migrando o banco de dados",
    activate: "Trocando para a versão nova",
    prune: "Removendo versões antigas",
    updater: "Reiniciando o atualizador",
  },
  stepState: {
    done: "Concluída",
    failed: "Falhou",
    skipped: "Ignorada",
  },
  preview: {
    install:
      "Atualizar agora instala o commit <commit>{{to}}</commit> da main do GitHub. Este servidor roda <commit>{{from}}</commit>.",
    installOnly: "Atualizar agora instala o commit <commit>{{to}}</commit> da main do GitHub.",
    none: "Já está atualizado: este servidor roda o commit mais novo da main do GitHub (<commit>{{commit}}</commit>).",
    refuseClone:
      "Este servidor roda uma compilação do seu próprio clone (<commit>{{running}}</commit>), mais nova que a main do GitHub (<commit>{{remote}}</commit>). Atualizar agora voltaria no tempo, então foi recusado. Para seguir, envie seus commits para a main do GitHub e atualize, ou faça o deploy de novo a partir do seu clone. Os comandos estão abaixo.",
    refuseOther:
      "Este servidor roda um código mais novo (<commit>{{running}}</commit>) que a main do GitHub (<commit>{{remote}}</commit>). Atualizar agora voltaria no tempo, então foi recusado. Para instalar um código mais antigo de propósito, use o comando abaixo.",
    unknownCommit: "um commit desconhecido",
    notCompared:
      "A Zetta ainda não comparou com o GitHub. Verificar atualizações faz essa leitura.",
    afterPush: "Depois de enviar seus commits para a main do GitHub",
    afterPushNote:
      "Rode no computador de onde você instalou. O comando instala a main do GitHub no servidor.",
    fromClone: "Faça o deploy de novo a partir do seu clone",
    fromCloneNote: "Rode dentro do seu clone. O comando instala o código que está lá.",
    olderRef: "Instalar uma versão mais antiga de propósito",
    olderRefNote:
      "Troque a referência pelo branch, tag ou commit que você quer. Rode dentro do seu clone.",
  },
  result: {
    unchangedTitle: "Já estava atualizada",
    started: "Começou <when>{{when}}</when>",
    finished: "Terminou <when>{{when}}</when>",
    took: "Levou {{time}}",
    stepsLabel: "Etapas",
    step: "Etapa",
    state: "Resultado",
    time: "Tempo",
    log: "Mostrar o fim do registro",
    logLabel: "O fim do registro da atualização",
    logFile: "O registro completo está em <file>{{file}}</file>, no computador que roda a Zetta.",
    reason: {
      UP_TO_DATE: "Já estava atualizada",
      NEVER_BACK: "Recusada: voltaria no tempo",
      DISK: "Falta espaço em disco",
      MEMORY: "Falta memória",
      BUILD: "A compilação falhou",
      BUILD_TIMEOUT: "A compilação demorou demais",
      INSTALL: "A instalação falhou",
      MIGRATE: "A migração do banco de dados falhou",
      NOT_READY_ROLLED_BACK: "A versão nova não respondeu, então a antiga foi restaurada",
      BUSY: "Outra atualização está em andamento",
      INTERRUPTED: "A atualização foi interrompida",
      SNAPSHOT: "Não foi possível salvar a cópia dos seus dados",
      PULL: "Não foi possível baixar o código novo",
      INSTALLER: "O instalador falhou",
      UNKNOWN: "A atualização falhou",
    },
  },
  newVersion: {
    message: "Uma versão nova da Zetta está rodando. Recarregue para usá-la.",
    reload: "Recarregar",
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

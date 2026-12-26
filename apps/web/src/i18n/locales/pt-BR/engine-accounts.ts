import type { Catalog } from "../../catalog";
import type { engineAccounts as en } from "../en/engine-accounts";

export const engineAccounts = {
  engine: {
    decision: "Modelo de decisão",
    fixture: "Teste offline",
    notInstalled: "Não instalado",
    agui: "Agente AG-UI",
  },
  agui: {
    title: "Agentes AG-UI",
    description:
      "Um agente que você roda em outro lugar e que fala AG-UI pode ser o motor de um bot. O Zetta envia cada turno a ele e mostra a resposta no chat; as chamadas dele às ferramentas do Zetta passam pelas mesmas verificações e cartões de aprovação de qualquer bot.",
    add: "Adicionar um agente",
    name: "Nome",
    namePlaceholder: "Agente de pesquisa",
    url: "Endereço",
    urlPlaceholder: "https://agents.example.com/run",
    urlHelp:
      "O endpoint AG-UI do agente. Endereços privados e locais só funcionam quando o administrador permite.",
    framework: "Feito com (opcional)",
    frameworkPlaceholder: "O framework, com suas palavras",
    header: "Cabeçalho de autorização (opcional)",
    headerHelp:
      "Enviado como o cabeçalho Authorization, por exemplo “Bearer …”. Fica guardado criptografado, nunca é mostrado de novo e nunca é dado a um bot.",
    save: "Adicionar agente",
    saved: "Agente adicionado.",
    empty: "Nenhum agente ainda.",
    remove: "Remover",
    removeQuestion:
      "Remover este agente? Os bots que rodam nele param até você escolher outro motor.",
    removed: "Agente removido.",
    pick: "Agente",
    choose: "Escolha um agente",
    unknown: "Um agente que não está mais cadastrado",
    none: "Adicione primeiro um agente em Studio > Contas.",
    edit: "Editar",
    editTitle: "Editar {{name}}",
    newHeader: "Novo cabeçalho de autorização",
    newHeaderHelp:
      "Deixe vazio para manter o cabeçalho salvo. Um valor novo o substitui; o salvo nunca é mostrado.",
    removeHeader: "Remover o cabeçalho",
    saveChanges: "Salvar alterações",
    updated:
      "Agente salvo. Os bots que rodam nele usam os novos dados a partir da próxima mensagem.",
  },
  thinking: {
    default: "Padrão do motor",
    off: "Desligado",
    none: "Nenhum",
    minimal: "Mínimo",
    low: "Baixo",
    medium: "Médio",
    high: "Alto",
    xhigh: "Muito alto",
    max: "Máximo",
    ultra: "Ultra",
    auto: "Automático",
  },
  account: {
    providerKey: "Chave {{provider}}",
    kindLogin: "Sessão iniciada",
    kindToken: "Token de assinatura",
    kindApiKey: "Chave de API",
    needsContainer:
      "Este servidor executa os bots direto no computador, o que não separa a conta de uma pessoa da de outra. As contas funcionam aqui quando quem administra o servidor ativar os contêineres.",
    signedOut: "Sessão encerrada",
    inUse: "Em uso",
    stillSignedOut:
      "A sessão continua encerrada. Entre de novo com Conectar outra conta e depois desconecte esta.",
    worksAgain: "{{name}} voltou a funcionar.",
    isInUse: "{{name}} é a conta em uso.",
    useThis: "Usar esta",
    disconnect: "Desconectar",
    disconnectQuestion:
      "Desconectar {{name}}? O que a Zetta guardou dela é removido. Os bots que a usavam passam a usar sua outra conta deste motor ou pedem que você conecte uma.",
    disconnected: "{{name}} desconectada.",
    goneLogin:
      "O motor informa que esta sessão não existe mais, então seus bots não rodam nela. Entre de novo ou, se já entrou, tente de novo.",
    goneSecret: "Seus bots não rodam nela. Tente de novo quando ela funcionar ou conecte uma nova.",
  },
  disconnected: {
    title: "{{engine}} está desconectado",
    connect:
      "{{name}} usa o {{engine}}, que não está conectado. Conecte de novo para o bot responder.",
    chooseAccount:
      "{{name}} usa uma conta do {{engine}} do workspace que está desconectada. Escolha outra conta nas configurações do bot ou peça a um administrador para conectá-la de novo.",
    chooseKey:
      "{{name}} usa o {{engine}} com uma chave escolhida para ele, e o provedor recusou essa chave. Escolha outra nas configurações do bot, em Contas de que este bot precisa.",
    owner:
      "{{name}} usa a conta do {{engine}} do dono do bot, que está desconectada. Peça ao dono para conectá-la de novo.",
    computer:
      "{{name}} usa o {{engine}} em um computador, onde ele não está conectado. Entre no {{engine}} naquele computador e envie uma mensagem.",
    openSettings: "Abrir as configurações do bot",
    later: "Agora não",
  },
  workspace: {
    label: "A conta {{engine}} do workspace: {{name}}",
    account: "A conta do workspace",
    isInUse: "{{name}} é a conta do workspace em uso.",
    disconnectOneOfSeveral:
      "Desconectar {{name}}? Os bots configurados para ela voltam para a conta do dono. Se era a conta em uso, a mais antiga das outras que funcionam assume o lugar.",
    disconnectOnly:
      "Desconectar a conta do workspace? Quem não tem conta própria deixa de rodar nela.",
    disconnected: "A conta do workspace foi desconectada.",
  },
  guided: {
    connected: "Conta conectada.",
    failed: "A entrada não foi concluída.",
    starting: "Iniciando…",
    again: "Começar de novo",
    start: "Iniciar a entrada",
    startingOnServer: "Iniciando a entrada no servidor…",
    approve: "Abra a página de entrada e aprove:",
    openPage: "Abrir a página de entrada",
    enterCode: "Digite lá este código de uso único:",
    codeSent: "Código enviado. Esperando a entrada aceitá-lo…",
    codeField: "Código da página de entrada",
    sending: "Enviando…",
    sendCode: "Enviar o código",
    comeBack: "Volte aqui. Esta página percebe sozinha quando você entrar.",
  },
  paste: {
    connected:
      "Conta conectada. O que você colou é guardado criptografado e não é mostrado de novo.",
    notSealed:
      "Este servidor ainda não consegue guardar um token ou uma chave: a chave de conexão dele não está definida. Peça a quem o administra.",
    whose: "Chave de quem",
    token: "Token",
    key: "Chave",
    name: "Nome (opcional)",
    connect: "Conectar",
  },
  connect: {
    forWorkspace:
      "Para o workspace inteiro: todos aqui sem conta própria neste motor rodam na que está em uso, e o que enviam conta nela. Enquanto outra estiver em uso, esta fica esperando até você escolhê-la ou um bot ser configurado para ela.",
    how: "Como conectar",
    choose: "Escolha como você quer conectar.",
  },
  area: {
    yours: "Suas contas {{engine}}",
    workspace: "Contas {{engine}} do workspace",
    covered: "Você não tem conta própria. Seus bots rodam na conta do workspace.",
    shares:
      "Você não tem conta própria. Seus bots rodam na sessão do próprio servidor, compartilhada por todos aqui.",
    notShared:
      "Você não tem conta própria. Nenhuma sessão é compartilhada neste servidor: conecte a sua para seus bots responderem.",
    required: "Você não tem conta própria. Conecte uma: este servidor só roda bots em uma conta.",
    connectAnother: "Conectar outra conta",
    connectMine: "Conectar minha conta",
    anotherForWorkspace: "Conectar outra para o workspace",
    oneForWorkspace: "Conectar uma para o workspace",
  },
  signIn: {
    label: {
      claude: "Entrar com sua assinatura do Claude",
      chatgpt: "Entrar com seu plano do ChatGPT",
      pasteToken: "Colar um token",
      pasteKey: "Colar uma chave de API",
      copilot: "Entrar com o GitHub Copilot",
      xai: "Entrar com o SuperGrok ou o X Premium",
      kimi: "Entrar com o Kimi Code",
      meta: "Entrar com a Meta",
    },
    help: {
      claude:
        "A Zetta abre a entrada do próprio Claude. Você aprova no navegador e cola aqui o código que ele mostrar.",
      claudeToken:
        "No seu computador, execute `claude setup-token`, entre e cole o token que ele mostrar.",
      codex:
        "A Zetta inicia a entrada do próprio Codex e mostra um link e um código de uso único. Você digita o código naquela página.",
      omp: "A Zetta inicia a entrada do próprio OMP. Você aprova no navegador e cola aqui o código ou o endereço final.",
      pi: "A Zetta inicia a entrada do próprio Pi e mostra um link e um código de uso único. Você digita o código naquela página.",
      piMeta:
        "A Zetta inicia a entrada do próprio Pi e mostra um link e um código de uso único. Você digita o código naquela página. A sessão da Meta não pode ser renovada: quando ela acabar, você entra de novo.",
      anthropicKey:
        "Uma chave do Anthropic Console. O uso é cobrado na conta da chave, por consumo.",
      openaiKey:
        "Uma chave da plataforma da OpenAI. O uso é cobrado na conta da chave, por consumo.",
      modelKey:
        "Uma chave do provedor dos modelos que este bot usa. O uso é cobrado na conta da chave, por consumo.",
      piKey:
        "Uma chave do provedor dos modelos que este bot usa. Os modelos Claude precisam de uma. O uso é cobrado na conta da chave, por consumo.",
      deepseekKey:
        "Uma chave da plataforma da DeepSeek. O uso é cobrado na conta da chave, por consumo.",
      cursorKey:
        "Uma chave do seu painel do Cursor. O uso é cobrado na conta da chave, por consumo.",
    },
  },
  fallbacks: {
    title: "Contas reserva",
    hint: "Quando a conta deste bot chega ao limite, a próxima conta da lista assume a mesma mensagem. A ordem importa: a primeira é tentada primeiro.",
    none: "Nenhuma conta reserva. Quando a conta chega ao limite, o bot espera, ou usa o motor reserva se tiver um.",
    list: "Contas reserva do bot",
    position: "Posição {{number}}",
    resting: "Descansando, volta {{when}}",
    up: "Subir",
    down: "Descer",
    remove: "Tirar da lista",
    add: "Adicionar uma conta reserva",
    choose: "Escolha uma conta",
    noneToAdd:
      "Todas as contas que você pode usar já estão na lista, ou nenhuma está conectada para este motor.",
    save: "Salvar contas reserva",
    saved: "Contas reserva salvas.",
    full: "Até {{max}} contas reserva.",
    session:
      "Uma conta reserva começa uma conversa nova com o bot: ela não leva a sessão salva da primeira conta.",
    ofWorkspace: "{{name}} (workspace)",
  },
  choice: {
    askerHelp:
      "Outras pessoas rodam este bot em uma conta própria. Em uma sala, ele roda na conta de quem abriu a sala.",
    roomsHelp:
      "As pessoas em uma sala com este bot não precisam de conta própria: as mensagens delas contam nesta conta.",
    everyoneHelp:
      "Todos que falam com este bot rodam nesta conta, e as mensagens deles contam nela. Eles não precisam de conta própria.",
    ofWorkspace: "Workspace · {{name}}",
    ofWorkspaceSignedOut: "Workspace · {{name}} (sessão encerrada)",
    saved: "Salvo.",
    account: "Conta",
    myDefault: "Minha conta em uso neste motor",
    workspaceDefault: "A conta do workspace em uso",
    noAccountYet: "Ainda não tenho conta",
    covered: "Você não tem conta própria no {{engine}}: isto roda na conta do workspace.",
    none: "Você não tem conta no {{engine}}.",
    connectInStudio: "Conecte uma em Studio {{gt}} Contas",
    usedFor: "Esta conta é usada",
    asker: "Só nas minhas conversas",
    rooms: "Nas minhas conversas e por todos nas minhas salas",
    everyone: "Por todos que falam com este bot",
    codeWarning:
      "Um bot com acesso a código consegue ler a sessão em que roda, então quem pode conversar com ele pode chegar a esta conta.",
    engine: "Motor",
    model: "Modelo",
    thinking: "Raciocínio",
    ownerTitle: "Sua conta para este bot",
    title: "Como este bot roda",
    ownerHint: "Qual conta roda este bot, a sua ou a do workspace, e quem mais roda nela.",
    ownerPaysHint:
      "Este bot roda no motor e na conta do dono, então você não precisa de conta própria para usá-lo.",
    otherHint:
      "Este bot é de outra pessoa, e o dono define como ele roda. O que você envia conta na sua conta.",
  },
  install: {
    downloading:
      "Baixando {{engine}}… Isso pode levar alguns minutos. Você pode sair desta página.",
    explain:
      "A Zetta baixa o programa oficial do {{engine}}, confere com o checksum publicado e o guarda em uma pasta própria. Depois, todos neste servidor podem usá-lo.",
    action: "Instalar {{engine}}",
    yourself: "Ou instale você mesmo no servidor:",
    asked: "Você pediu ao administrador. O Em dia avisa quando estiver instalado.",
    ask: "Pedir ao administrador para instalar",
    image: "Quem administra o servidor reconstrói a imagem, a partir da pasta da Zetta:",
    command: "Quem administra o servidor digita isto naquele computador:",
    missing: "{{engine}} não está instalado neste servidor",
    botsOn: "Bots no {{engine}}",
    tryOne: "Estes bots rodam nele. Envie uma mensagem a um deles para testar:",
  },
  limits: {
    title: "Limites de IA",
    resting: "Descansando, volta {{when}}",
    lede: "O que cada conta conectada ainda pode usar: Claude, ChatGPT, Copilot e as demais.",
    refresh: "Verificar de novo",
    refreshing: "Verificando…",
    checked: "Verificado {{when}}",
    workspace: "Workspace",
    empty: "Nenhuma conta conectada ainda.",
    connect: "Conecte uma em Contas",
    openAccounts: "Abrir Contas",
    note: "Lido dos dados de uso de cada fornecedor. A Zetta guarda uma leitura por dois minutos. Os números podem diferir em alguns pontos percentuais da página do próprio fornecedor.",
    uncovered: {
      badge: "Sem conta",
      connect: "Conectar {{engine}}",
      server_login_one:
        "{{count}} bot roda no login do próprio servidor, cujos limites a Zetta não consegue ler.",
      server_login_many:
        "{{count}} de bots rodam no login do próprio servidor, cujos limites a Zetta não consegue ler.",
      server_login_other:
        "{{count}} bots rodam no login do próprio servidor, cujos limites a Zetta não consegue ler.",
      no_account_one: "{{count}} bot não tem conta para este motor, então não consegue rodar.",
      no_account_many:
        "{{count}} de bots não têm conta para este motor, então não conseguem rodar.",
      no_account_other: "{{count}} bots não têm conta para este motor, então não conseguem rodar.",
    },
    window: {
      five_hour: "Janela de 5 horas",
      weekly: "Semanal",
      weekly_opus: "Semanal · Opus",
      weekly_sonnet: "Semanal · Sonnet",
      monthly_premium: "Requisições premium deste mês",
    },
    used: "{{percent}}% usado",
    unlimited: "Ilimitado",
    counts: "{{used}} de {{total}} usados",
    resets: "Reinicia {{when}}",
    resetDue: "Já deveria ter reiniciado, verifique de novo",
    state: {
      per_use: "Cobrada por uso. Uma chave não tem limite para mostrar aqui.",
      unsupported: "O fornecedor desta conta não mostra limites aqui.",
      signed_out: "Sessão encerrada. Entre de novo para ver os limites.",
      expired: "O login está antigo. Rode um bot nesta conta para renová-lo e verifique de novo.",
      refused: "O fornecedor não enviou limites para esta conta.",
      unreachable: "Não foi possível falar com o fornecedor. Tente de novo em instantes.",
    },
  },
} satisfies Catalog<typeof en>;

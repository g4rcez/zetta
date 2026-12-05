import type { Catalog } from "../../catalog";
import type { identity as en } from "../en/identity";

export const identity = {
  signOut: "Sair",
  invitationToken: "Token do convite",
  journey: {
    title: "Verificando seu acesso",
    checking: "Verificando sua participação…",
    retry: "Consultar status de novo",
    accountCreated: "Sua conta foi criada. Entre para terminar de aceitar o convite.",
    sessionUnconfirmed:
      "Não foi possível confirmar sua sessão. Entre de novo ou fale com o operador da instalação.",
  },
  enrollment: {
    title: "Entre nesta instalação",
    intro:
      "Você entrou, mas esta conta não tem participação ativa. Cole seu convite ou peça um ao operador da instalação.",
    checking: "Verificando participação…",
    accept: "Aceitar convite",
    wait: "Aguarde a solicitação atual.",
    alreadyAccepted: "Já aceitou um convite? Consulte seu status.",
    checkStatus: "Consultar status",
  },
  invite: {
    title: "Convidar um membro",
    intro:
      "Os convites expiram e só podem ser usados uma vez, pela conta convidada. Nesta tela só dá para revogar o convite mostrado aqui.",
    email: "E-mail do convidado",
    emailRequired: "Digite o e-mail da conta convidada",
    userId: "ID de conta existente (opcional)",
    role: "Função",
    chief: "Chief da pessoa",
    ownChief: "Um Chief próprio",
    chiefShared:
      "A pessoa conversa com este seu bot como o Chief dela. Ele continua sendo seu: o que você mudar nele muda para ela.",
    chiefEmpty:
      "Deixe vazio e a Zetta cria um Chief que pertence à pessoa. Ou escolha um dos seus bots.",
    creating: "Criando convite…",
    create: "Criar convite",
    created: "Convite criado",
    id: "ID do convite: {{id}}",
    expires: "Expira em:",
    shownOnce:
      "Este token é mostrado só uma vez. Compartilhe em particular. Se você ocultar o token ou sair desta tela, ele deixa de aparecer aqui.",
    copy: "Copiar token",
    hide: "Ocultar token",
    hidden: "Token oculto. Mantenha esta tela aberta se precisar revogar este convite.",
    revoking: "Revogando…",
    revoke: "Revogar convite",
    finish: "Concluir",
    statusCreating: "Criando um convite. Aguarde.",
    statusRevoking: "Revogando o convite. Aguarde.",
    revoked: "Convite revogado.",
    createdCopy: "Convite criado. Copie o token antes de ocultá-lo.",
    lostResponse:
      "{{error}} Se a resposta se perdeu, um convite pode ter sido criado. Fale com o operador da instalação antes de emitir outro.",
    copied: "Token do convite copiado. Compartilhe em particular com a conta convidada.",
    copyUnavailable: "Não foi possível copiar. Selecione o token e copie manualmente.",
    hiddenStillRevocable: "Token oculto. Você ainda pode revogar este convite.",
    finished: "Concluído. Você pode criar outro convite.",
  },
  role: {
    owner: "Dono",
    admin: "Administrador",
    member: "Membro",
  },
  roleHelp: {
    member: "Usa o workspace: os próprios bots e os compartilhados com a equipe.",
    admin: "Também convida pessoas, define funções e muda as configurações do workspace.",
  },
  consent: {
    loading: "Carregando a solicitação…",
    invalidTitle: "Esta solicitação não é válida",
    invalidBody: "O link expirou ou foi alterado. Inicie a conexão de novo pelo seu aplicativo.",
    signedOutTitle: "Entre para continuar",
    signedOutBody: "Sua sessão terminou. Entre e inicie a conexão de novo pelo seu aplicativo.",
    goToSignIn: "Ir para a tela de entrada",
    title: "Conectar {{name}} à Zetta?",
    titleUnnamed: "Conectar este aplicativo à Zetta?",
    publisher:
      "Publicado por <host/>. Permita apenas aplicativos que você mesmo começou a conectar.",
    abilities: "Ele poderá:",
    deny: "Negar",
    connecting: "Conectando…",
    allow: "Permitir",
    unreachable: "Não foi possível acessar a Zetta. Verifique sua conexão e tente de novo.",
  },
  scope: {
    mcpRead:
      "Ver seus bots, conversas, integrações, rotinas, memória, tarefas e o organograma da empresa, e ler os e-mails das suas caixas conectadas",
    mcpWrite:
      "Criar e alterar bots, conversas, integrações, rotinas, itens de memória e tarefas por você, além do organograma da empresa se você for o administrador",
    openid: "Confirmar quem você é",
    profile: "Ver seu nome",
    email: "Ver seu endereço de e-mail",
    offlineAccess: "Permanecer conectado até você desconectar",
  },
  pair: {
    expired: "Este código não vale mais. Gere um novo no computador.",
    failedTitle: "Este celular não entrou na conta",
    signInWithEmail: "Entrar com seu e-mail",
    signingIn: "Entrando…",
    pairing: "Pareando este celular com sua conta.",
  },
} satisfies Catalog<typeof en>;

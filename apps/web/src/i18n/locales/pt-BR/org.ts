import type { Catalog } from "../../catalog";
import type { org as en } from "../en/org";

export const org = {
  rank: { ceo: "CEO", executive: "Executivo", lead: "Líder de equipe", member: "Membro" },
  section: {
    title: "Organização",
    loading: "Carregando o organograma…",
    noSeat: "Este bot não ocupa nenhuma posição no organograma da empresa.",
    open: "Abrir a organização",
  },
  reports: {
    top: "Topo da empresa",
    to: "Responde a {{name}}",
    toOpenSeat: "Responde a uma posição em aberto ({{title}})",
    seeOnChart: "Ver no organograma",
  },
  teamLine: "No organograma da empresa, esta equipe é liderada por <seat/>.",
  seat: {
    open: "Posição em aberto",
    openWas: "Posição em aberto (antes: {{name}})",
    leads: "Lidera {{team}}",
    private: "Privado",
    privateToYou: "Privado, só seu",
    privateBot: "Bot privado: só o dono pode conversar com ele",
  },
  problem: {
    memberRemoved: "{{name}} não é mais membro, então esta posição está em aberto.",
    botPrivateMine:
      "Seu bot {{name}} voltou a ser privado, então saiu desta posição. Compartilhe-o com a equipe para colocá-lo de volta.",
    botPrivate:
      "{{name}} não é mais compartilhado com a equipe, então esta posição está em aberto.",
    botArchived: "{{name}} foi arquivado, então esta posição está em aberto.",
    botMissing: "{{name}} não existe mais, então esta posição está em aberto.",
  },
  links: {
    room_one: "{{count}} sala",
    room_many: "{{count}} de salas",
    room_other: "{{count}} salas",
    workflow_one: "{{count}} fluxo de trabalho",
    workflow_many: "{{count}} de fluxos de trabalho",
    workflow_other: "{{count}} fluxos de trabalho",
    handoff_one: "{{count}} repasse de decisão",
    handoff_many: "{{count}} de repasses de decisão",
    handoff_other: "{{count}} repasses de decisão",
    sentence: "Trabalham juntos em {{shared}}",
    pair: "{{first}} e {{second}}",
    labelled: "{{first}} e {{second}}: {{sentence}}",
    heading: "Quem trabalha com quem",
    legend: "Bots que trabalham juntos",
    loading: "Olhando salas, fluxos de trabalho e repasses…",
    none: "Ainda não há dois bots do organograma trabalhando juntos. Salas em comum, etapas de fluxos de trabalho e repasses de decisão aparecem aqui.",
    point:
      "Aponte para uma linha, ou selecione-a pelo teclado, para ver por que os dois bots estão ligados.",
  },
  canvas: {
    label: "Organograma. Selecione uma posição para ver e alterar.",
    overview: "Visão geral do organograma",
    showReports: "Mostrar as {{total}} abaixo de {{title}}",
    hideReports: "Ocultar as {{total}} abaixo de {{title}}",
  },
  outline: {
    label: "Estrutura da organização",
    show: "Mostrar o que está abaixo de {{title}}",
    hide: "Ocultar o que está abaixo de {{title}}",
  },
  page: {
    title: "Organização",
    readOnly: "Só o administrador altera o organograma.",
    find: "Buscar uma posição ou pessoa",
    noMatch: "Nada encontrado",
    position: "{{index}} de {{total}}",
    found_one: "{{count}} resultado. Enter mostra o primeiro.",
    found_many: "{{count}} de resultados. Enter mostra o primeiro.",
    found_other: "{{count}} resultados. Enter mostra o primeiro.",
    whatToShow: "O que mostrar",
    howToDraw: "Como desenhar",
    view: { chart: "Organograma", list: "Lista" },
    show: { everyone: "Todos", people: "Pessoas", bots: "Bots", links: "Trabalha com" },
  },
  done: {
    chartDrawn: "Organograma desenhado",
    chartStarted: "Organograma iniciado",
    chartFromTeams: "Organograma desenhado a partir das suas equipes",
    seatSaved: "Posição salva",
    saved: "Salvo",
    seatUpdated: "Posição atualizada",
    moved: "Movida",
    seatAdded: "Posição adicionada",
    teamAdded: "Equipe adicionada",
    seatRemoved: "Posição removida",
  },
  start: {
    notDrawn:
      "O administrador ainda não desenhou o organograma da empresa. Quando fizer isso, você verá aqui quem lidera o quê e a quem cada pessoa e bot responde.",
    heading: "Desenhe sua organização",
    intro:
      "Comece por uma estrutura parecida com a sua e depois ajuste: coloque pessoas e bots nas posições, mova as posições e renomeie-as.",
    fromTeams: "Desenhar a partir das minhas equipes",
    fromTeamsText:
      "Cada equipe vira uma unidade, o chefe dela lidera e os bots ocupam uma posição. Você vê o rascunho e ajusta antes que algo seja salvo.",
    review: "Revisar o rascunho",
    use: "Usar esta estrutura",
    summary: "{{total}} posições. {{root}}.",
    summaryOver: "{{total}} posições. {{root}} acima de {{top}}.",
    underCeo: "Fica abaixo de uma posição de CEO em aberto.",
    andMore: "{{list}} e mais {{total}}",
    ceoOnly: "Começar só com um CEO",
    ceoOnlyText: "Depois adicione posições uma a uma a partir de uma lista de cargos comuns.",
  },
  draft: {
    seats: "Posições que serão criadas",
    ceoOpen: "posição em aberto, você pode colocar uma pessoa nela",
    openSeat: "posição em aberto",
    heading: "Suas equipes como organograma",
    intro:
      "Cada equipe vira uma unidade. O chefe dela lidera e os bots ocupam uma posição abaixo dele. Nada é salvo até você criar as posições. Desmarque o que deve ficar de fora; depois você pode renomear e mover as posições.",
    noTeams:
      "Você ainda não tem equipes. Crie primeiro uma equipe de bots ou comece por uma estrutura.",
    skipped: "Sem posição própria",
    skippedLine: "{{name}} ({{team}}): {{reason}}.",
    reason: {
      private: "é privado: compartilhe com a equipe primeiro",
      archived: "está arquivado",
      chiefOfStaff: "um chefe de gabinete pessoal não pode ocupar uma posição",
      alreadySeated: "já tem uma posição em outra equipe",
      tooMany: "o organograma está cheio",
    },
    create_one: "Criar {{count}} posição",
    create_many: "Criar {{count}} de posições",
    create_other: "Criar {{count}} posições",
    createThese: "Criar estas posições",
    back: "Voltar",
  },
  picker: {
    find: "Buscar uma pessoa ou um bot",
    who: "Quem pode ocupar",
    people: "Pessoas",
    bots: "Bots",
    peopleCount: "Pessoas ({{total}})",
    botsCount: "Bots ({{total}})",
    leaveOpen: "Deixar em aberto",
    noPerson: "Ninguém encontrado.",
    noBotYet: "Você ainda não tem bots. Crie um na página Bots.",
    noBot: "Nenhum bot encontrado.",
  },
  add: {
    heading: "Adicionar uma posição abaixo de <name/>",
    label: "Adicionar uma posição abaixo de {{title}}",
    nobody: "Ninguém ainda. A posição fica em aberto.",
    change: "Alterar",
    whoLabel: "Quem vai ocupar",
    who: "1. Quem ocupa?",
    whatLabel: "O que é a posição",
    what: "2. O que é?",
    titlePlaceholder: "Por exemplo, Gerente de comunidade",
    roles: "Cargos que a maioria das equipes tem",
    submit: "Adicionar posição",
    chooseFirst: "Primeiro escolha quem ocupa, ou deixe em aberto.",
    wholeTeam: "Ou adicione uma equipe inteira",
    preset_one: "{{title}} ({{count}} posição)",
    preset_many: "{{title}} ({{count}} de posições)",
    preset_other: "{{title}} ({{count}} posições)",
  },
  details: {
    hint: "Os bots nesta posição leem este texto antes de trabalhar, então escreva pelo que a posição é responsável.",
    title: "Título",
    level: "Nível",
    unitOrDepartment: "Unidade ou departamento",
    unit: "Unidade",
    responsible: "Pelo que é responsável",
    discard: "Descartar",
    save: "Salvar a posição",
    runsTeam: "Comanda uma equipe",
    noTeam: "Nenhuma equipe",
    teamHint:
      "Vincular uma das suas equipes mostra o nome dela a todos que leem o organograma. A equipe mantém o próprio bot chefe para coordenar as salas.",
    saveTeam: "Salvar a equipe",
    howLabel: "Como funciona este tipo de posição",
    how: "Como funciona o cargo de {{role}}",
    decides: "Decide por conta própria",
    goesUp: "Leva ao gestor",
    nothing: "Nada foi escrito ainda.",
    runs: "Comanda a equipe {{team}}.",
    fold: "Título, nível e pelo que é responsável",
  },
  panel: {
    label: "Posição: {{title}}",
    emptyLabel: "Posição",
    heldBy: "Ocupada por",
    assign: "Atribuir uma pessoa ou um bot",
    changeHolder: "Alterar quem ocupa",
    reportsTo: "Responde a",
    nobodyTop: "A ninguém: este é o topo do organograma.",
    line: "O trabalho travado ou bloqueado sobe por esta linha, e os bots nesta posição sabem a quem perguntar.",
    manager: "Gestor",
    move: "Mover esta posição",
    earlier: "Antes",
    later: "Depois",
    reportsHere: "Respondem a esta posição ({{total}})",
    nobodyReports: "Ninguém responde a esta posição.",
    addUnder: "Adicionar uma posição abaixo desta",
    addUnderNamed: "Adicionar uma posição abaixo de {{title}}",
    reportingLine: "Linha de comando",
    close: "Fechar a posição",
    remove: "Remover esta posição",
    under_one:
      "{{count}} posição abaixo dela passará a responder ao gestor dela. Ninguém é excluído.",
    under_many:
      "{{count}} de posições abaixo dela passarão a responder ao gestor dela. Ninguém é excluído.",
    under_other:
      "As {{count}} posições abaixo dela passarão a responder ao gestor dela. Ninguém é excluído.",
    nobodyUnder: "Ninguém responde a ela. Ninguém é excluído.",
    ceoRemove: "A posição de CEO só pode ser removida quando ninguém responde a ela.",
    removeQuestion: "Remover {{title}}?",
    selectEdit:
      "Selecione uma posição para ver quem ocupa, alterá-la ou adicionar uma posição abaixo dela.",
    selectRead: "Selecione uma posição para ver quem ocupa e a quem ela responde.",
  },
  roles: {
    ceo: {
      title: "CEO",
      unit: "Empresa",
      description:
        "Define a direção da empresa e responde pelos resultados. Todos os outros respondem, em última instância, a esta posição.",
      decides: "Prioridades, limites de orçamento e quem lidera cada área.",
      goesUp: "Nada: este é o topo. Riscos grandes vão para os sócios ou o conselho.",
    },
    coo: {
      title: "COO",
      unit: "Operações",
      description:
        "Mantém a empresa funcionando no dia a dia: processos, ritmo de contratação e garantia de que as equipes entregam.",
      decides: "Como o trabalho flui entre as equipes e qual processo mudar.",
      goesUp: "Mudanças no plano, custos altos e conflitos entre líderes.",
    },
    cto: {
      title: "CTO",
      unit: "Engenharia",
      description:
        "Responde pela tecnologia: o que é construído, como é construído e se continua confiável e seguro.",
      decides: "Ferramentas, arquitetura e prioridades técnicas.",
      goesUp: "Gastos altos, incidentes de segurança e tudo que muda a promessa do produto.",
    },
    cfo: {
      title: "CFO",
      unit: "Finanças",
      description:
        "Responde pelo dinheiro: orçamento, gastos, previsões e relatórios para os sócios.",
      decides: "Como o orçamento aprovado é gasto e quais custos cortar.",
      goesUp: "Aumentos de orçamento, novas dívidas e pagamentos únicos de valor alto.",
    },
    cmo: {
      title: "CMO",
      unit: "Marketing",
      description: "Responde por como o mercado ouve falar de nós: marca, campanhas e mensagem.",
      decides: "Planos de campanha, canais e o tom da marca.",
      goesUp:
        "Mudanças na marca, gastos altos com campanhas e declarações públicas sobre uma crise.",
    },
    cpo: {
      title: "Diretor de produto",
      unit: "Produto",
      description:
        "Responde pelo que o produto faz e por quê: o roadmap, o que construir em seguida e o que deixar de fora.",
      decides: "A ordem do roadmap e o que é lançado.",
      goesUp: "Uma mudança de direção e tudo que altera uma data prometida.",
    },
    headEngineering: {
      title: "Chefe de engenharia",
      unit: "Engenharia",
      description:
        "Lidera todas as equipes de engenharia: contratação, entrega e saúde do código. Responde ao CTO ou ao CEO.",
      decides: "Estrutura das equipes, planos de entrega e padrões técnicos.",
      goesUp: "Datas perdidas, gastos altos e problemas com pessoas que precisam do CEO.",
    },
    engManager: {
      title: "Gerente de engenharia",
      unit: "Engenharia",
      description:
        "Lidera uma equipe de engenharia: mantém o trabalho andando, destrava as pessoas e dá feedback.",
      decides: "Quem trabalha em quê e como a equipe planeja as semanas.",
      goesUp: "Uma data que vai atrasar, alguém que precisa de ajuda e tudo que exige orçamento.",
    },
    techLead: {
      title: "Líder técnico",
      unit: "Engenharia",
      description:
        "Orienta como a equipe constrói: desenha a solução, revisa as mudanças difíceis e mantém o código simples.",
      decides: "Como uma funcionalidade é construída e como é uma boa mudança.",
      goesUp: "Uma decisão que afeta outras equipes ou que é cara de desfazer.",
    },
    softwareEngineer: {
      title: "Engenheiro de software",
      unit: "Engenharia",
      description: "Constrói e corrige o produto: escreve o código, testa e explica o que mudou.",
      decides: "Como escrever uma mudança pedida, dentro dos padrões da equipe.",
      goesUp:
        "Tudo que não está claro, uma mudança maior que o pedido e qualquer risco a dados de clientes.",
    },
    qaEngineer: {
      title: "Engenheiro de QA",
      unit: "Engenharia",
      description:
        "Verifica se o produto funciona antes de os clientes o verem: encontra bugs e diz como reproduzi-los.",
      decides: "Se uma mudança passa nas verificações e o que testar em seguida.",
      goesUp: "Um bug grave perto de um lançamento e tudo que impede um lançamento.",
    },
    devopsSre: {
      title: "Engenheiro de DevOps / confiabilidade",
      unit: "Engenharia",
      description:
        "Mantém o produto no ar: implantações, monitoramento e correção rápida de quedas.",
      decides: "Como implantar e como responder a um alerta.",
      goesUp: "Uma queda que os clientes percebem e qualquer custo que cresce rápido.",
    },
    productManager: {
      title: "Gerente de produto",
      unit: "Produto",
      description:
        "Transforma o que os clientes precisam em trabalho claro: escreve o que construir, por quê e como saber que terminou.",
      decides: "Os detalhes de uma funcionalidade e a ordem do trabalho dentro de um projeto.",
      goesUp: "Uma mudança de escopo, uma data perdida e uma escolha que afeta outras equipes.",
    },
    productDesigner: {
      title: "Designer de produto",
      unit: "Produto",
      description: "Desenha a aparência e o uso do produto, e testa com usuários reais.",
      decides: "Layouts, textos na tela e a aparência de uma funcionalidade.",
      goesUp: "Uma mudança na marca e um design que exige muito trabalho extra.",
    },
    dataAnalyst: {
      title: "Analista de dados",
      unit: "Dados",
      description: "Encontra respostas nos números e as explica para que as pessoas decidam.",
      decides: "Quais dados usar e como apresentá-los.",
      goesUp: "Um resultado que muda um plano e qualquer dúvida sobre a qualidade dos dados.",
    },
    marketingManager: {
      title: "Gerente de marketing",
      unit: "Marketing",
      description:
        "Lidera a equipe de marketing: planeja campanhas, acompanha os resultados e mantém a mensagem clara.",
      decides: "Quais campanhas rodam e como o tempo da equipe é usado.",
      goesUp: "Gastos além do plano e tudo que o público possa entender como promessa.",
    },
    contentWriter: {
      title: "Redator de conteúdo",
      unit: "Marketing",
      description: "Escreve e edita artigos, e-mails e posts na voz da empresa.",
      decides: "Palavras, estrutura e quais exemplos usar.",
      goesUp:
        "Afirmações sobre o produto, números que precisam de fonte e tudo sobre um concorrente.",
    },
    salesLead: {
      title: "Líder de vendas",
      unit: "Vendas",
      description: "Lidera a equipe de vendas: define metas, revisa negócios e orienta quem vende.",
      decides: "Quais negócios buscar e como dividir os leads.",
      goesUp: "Descontos além do limite, cláusulas especiais e um negócio grande em risco.",
    },
    accountExecutive: {
      title: "Executivo de contas",
      unit: "Vendas",
      description:
        "Conversa com potenciais clientes e clientes, entende o que precisam e fecha o negócio.",
      decides: "Como conduzir uma conversa e qual retorno enviar.",
      goesUp: "Um desconto, uma promessa sob medida e um cliente que quer sair.",
    },
    supportLead: {
      title: "Líder de atendimento ao cliente",
      unit: "Suporte",
      description:
        "Lidera a equipe de suporte: mantém as respostas rápidas e boas, e leva os problemas dos clientes à equipe de produto.",
      decides: "Como a fila é dividida e quais respostas viram padrão.",
      goesUp: "Um reembolso além do limite, um cliente irritado e um bug que atinge muita gente.",
    },
    supportAgent: {
      title: "Atendente de suporte",
      unit: "Suporte",
      description: "Responde clientes, resolve o que pode e repassa o que não pode.",
      decides: "Como explicar uma correção e qual resposta padrão serve.",
      goesUp:
        "Reembolsos, problemas de conta que não consegue resolver e tudo sobre segurança ou privacidade.",
    },
    peopleHr: {
      title: "Gerente de pessoas e RH",
      unit: "Pessoas",
      description: "Cuida das pessoas: contratação, integração, feedback e a saúde da equipe.",
      decides: "Como a integração acontece e quais perguntas entram em uma entrevista.",
      goesUp:
        "Propostas de contratação, conflitos entre pessoas e qualquer mudança de salário ou contrato.",
    },
    financeOps: {
      title: "Gerente de finanças e operações",
      unit: "Finanças",
      description:
        "Cuida da contabilidade, paga as contas e garante que a empresa siga as próprias regras.",
      decides: "Quais faturas pagar dentro do orçamento e como arquivar os registros.",
      goesUp: "Gastos acima do orçamento, pagamentos atrasados e tudo sobre impostos.",
    },
    legalCounsel: {
      title: "Assessor jurídico",
      unit: "Jurídico",
      description: "Lê contratos e normas e diz o que a empresa pode e não pode fazer.",
      decides: "Se um contrato padrão pode ser assinado como está.",
      goesUp:
        "Tudo que vai à Justiça, uma norma que a empresa pode ter descumprido e cláusulas incomuns.",
    },
    executiveAssistant: {
      title: "Assistente executivo",
      unit: "Empresa",
      description:
        "Mantém o dia de um líder em ordem: agenda, mensagens, viagens e anotações de reuniões.",
      decides: "Como organizar o dia e quais mensagens de rotina responder.",
      goesUp: "Tudo que compromete o dinheiro ou o tempo do líder de um jeito novo.",
    },
  },
  presets: {
    soloFounder: {
      title: "Fundador solo com bots",
      description: "Você no topo e um bot para cada trabalho que gostaria de delegar.",
    },
    smallStartup: {
      title: "Startup pequena",
      description: "Um CEO com tecnologia, produto, marketing, vendas, suporte e finanças.",
    },
    agency: {
      title: "Agência ou empresa de serviços",
      description: "Entrega sob um líder de operações, vendas ao lado e finanças junto ao topo.",
    },
    productTeam: {
      title: "Equipe de produto de software",
      description: "Engenharia com seus gerentes, além de produto, design e confiabilidade.",
    },
    supportDesk: {
      title: "Central de atendimento ao cliente",
      description:
        "Um líder de suporte, os atendentes que respondem e um analista que encontra padrões.",
    },
  },
} satisfies Catalog<typeof en>;

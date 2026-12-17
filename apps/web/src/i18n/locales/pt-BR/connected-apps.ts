import type { Catalog } from "../../catalog";
import type { connectedApps as en } from "../en/connected-apps";

export const connectedApps = {
  page: {
    title: "Apps conectados",
    lede: "Todos os apps que a sua conta Composio oferece. Conecte um à sua conta e os seus bots podem usá-lo.",
    empty: "A Composio não listou nenhum app.",
    emptyFiltered: "Nenhum app corresponde a isso.",
    loadError: "Não foi possível carregar os apps.",
    loadMore: "Mostrar mais apps",
    bots: "Um bot usa estes apps quando o plugin Composio está ligado para ele:",
    botsLink: "escolha os bots em Plugins",
  },
  filter: {
    region: "Encontre um app",
    search: "Buscar apps",
    category: "Categoria",
    all: "Todos",
  },
  card: {
    connect: "Conectar",
    disconnect: "Desconectar",
    tools_one: "{{count}} ação",
    tools_many: "{{count}} ações",
    tools_other: "{{count}} ações",
  },
  state: {
    connected: "Conectado",
    notConnected: "Sem login",
  },
  needsPlugin: {
    text: "Conecte primeiro a sua conta Composio: é nela que ficam os apps em que você entra.",
    link: "Configurar a Composio em Plugins",
  },
} as const satisfies Catalog<typeof en>;

import type { Catalog } from "../../catalog";
import type { code as en } from "../en/code";

export const code = {
  access: "Acesso a código",
  on: "Ativado",
  off: "Desativado",
  saved: "Acesso a código salvo.",
  turnedOff: "O acesso a código está desativado.",
  identitySaved: "Identidade dos commits salva.",
  enabled:
    "Este bot pode clonar repositórios, ler e editar código, rodar git, criar branches, fazer commit e push no seu diretório de código persistente. Para repositórios privados e para fazer push, adicione uma conta do GitHub em Contas e exija essa conta para este bot.",
  disabled: "Este bot não pode rodar git nem mexer em código.",
  commitAs: "Fazer commit como",
  identity: {
    gitConfig: "Configuração git do servidor (padrão)",
    bot: "Este bot ({{address}})",
    account: "E-mail da minha conta",
    custom: "Outro e-mail",
  },
  help: {
    gitConfig:
      "Os commits usam o nome e o e-mail do git configurados no servidor. Se não houver, usam o endereço do bot.",
    bot: "Os commits usam o nome do bot e o endereço dele.",
    account:
      "Os commits usam o nome e o e-mail da sua conta na Zetta. Eles aparecem no histórico do repositório.",
    custom: "Os commits usam o nome do bot e o e-mail abaixo.",
  },
  email: "E-mail dos commits",
  emailPlaceholder: "voce@example.com",
} satisfies Catalog<typeof en>;

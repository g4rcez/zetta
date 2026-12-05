import type { Catalog } from "../../catalog";
import type { inbound as en } from "../en/inbound";

export const inbound = {
  title: "Mensagens recebidas",
  never: "nunca",
  ownerOnly: "Só o dono pode deixar um bot responder mensagens recebidas.",
  intro:
    "{{name}} pode responder novas mensagens que as pessoas enviam para você. Elas são lidas como texto não confiável, sem acesso a código, e o bot só pode responder na conversa de onde a mensagem veio, passar para você ou abrir uma sala com os bots que você permitiu em Salas.",
  noPlugin: "Instale primeiro um plugin de mensagens (WhatsApp ou Telegram) em Studio > Plugins.",
  nowAnswers: "{{name}} agora responde as mensagens do {{channel}}.",
  noLongerAnswered: "As mensagens do {{channel}} não são mais respondidas.",
  answer: "Responder novas mensagens do {{channel}}",
  checked: "Novas mensagens verificadas.",
  checkNow: "Verificar agora",
  connectFirst: "Primeiro conecte o {{plugin}} a {{name}} (Studio > Plugins > {{plugin}} > Bots).",
  moves: "{{current}} responde o {{channel}} agora; ao ativar, isso passa para {{name}}.",
  saved: "Salvo.",
  direct: "Conversas diretas",
  groups: "Grupos",
  onlyChats: "Somente estas conversas (opcional)",
  onlyChatsPlaceholder: "Telefones ou ids de conversa, separados por vírgula",
  lastChecked: "Última verificação: {{when}}",
  allowSending:
    "Para {{name}} poder responder, ative o envio nas configurações do plugin {{plugin}}.",
} satisfies Catalog<typeof en>;

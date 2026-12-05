import type { Catalog } from "../../catalog";
import type { common as en } from "../en/common";

export const common = {
  loading: "Carregando…",
  saving: "Salvando…",
  save: "Salvar",
  cancel: "Cancelar",
  delete: "Excluir",
  remove: "Remover",
  close: "Fechar",
  edit: "Editar",
  copy: "Copiar",
  retry: "Tentar de novo",
  ownerOnly: "Só o dono pode mudar isto.",
  tryAgain: "Tentar de novo",
} satisfies Catalog<typeof en>;

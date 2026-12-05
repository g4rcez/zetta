import type { Catalog } from "../../catalog";
import type { shared as en } from "../en/shared";

export const shared = {
  loading: "Carregando",
  hold: { keepHolding: "Continue segurando para confirmar." },
} satisfies Catalog<typeof en>;

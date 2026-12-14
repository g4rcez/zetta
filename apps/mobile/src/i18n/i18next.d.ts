import "i18next";
import type { en } from "./en";

declare module "i18next" {
  interface CustomTypeOptions {
    returnNull: false;
    resources: { translation: typeof en };
  }
}

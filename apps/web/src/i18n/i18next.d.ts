import "i18next";
import type { en } from "./locales/en";

// `t` takes only keys that exist in the English text, and a key's `{{values}}` are checked.
declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "common";
    returnNull: false;
    resources: typeof en;
  }
}

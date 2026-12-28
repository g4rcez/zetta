import { shell } from "../shell";
import { startLauncher } from "./app";

void startLauncher({
  shell,
  document,
  languages: navigator.languages,
  session: sessionStorage,
  go: (url) => window.location.assign(url),
  stay: () => window.stop(),
});

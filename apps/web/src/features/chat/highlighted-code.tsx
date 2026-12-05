import { code } from "@streamdown/code";
import { useMemo } from "react";
import { Streamdown, type StreamdownTranslations } from "streamdown";

import { useTranslation } from "@/i18n";

import { fence } from "./code-fence";
import { PeleDiagram } from "./diagram";

/** Syntax highlighting (Shiki) for the code blocks Streamdown draws. Themes follow the page: `github-light` and `github-dark`. */
export const codePlugins = { code };

/** `codePlugins` plus Mermaid diagrams drawn by Pele. A reply that is still streaming keeps `codePlugins`: the diagram's text is not whole yet. */
export const diagramPlugins = {
  ...codePlugins,
  renderers: [{ language: "mermaid", component: PeleDiagram }],
};

/** What Streamdown writes on its own buttons, in the language shown. Give it to every `<Streamdown translations>`. */
export function useStreamdownText() {
  const { t } = useTranslation(["chat"]);
  return useMemo(
    (): Partial<StreamdownTranslations> => ({
      copyCode: t("markdown.copyCode"),
      downloadFile: t("markdown.downloadFile"),
      downloadDiagram: t("markdown.downloadDiagram"),
      downloadDiagramAsSvg: t("markdown.downloadDiagramAsSvg"),
      downloadDiagramAsPng: t("markdown.downloadDiagramAsPng"),
      downloadDiagramAsMmd: t("markdown.downloadDiagramAsMmd"),
      viewFullscreen: t("markdown.viewFullscreen"),
      exitFullscreen: t("markdown.exitFullscreen"),
      zoomIn: t("markdown.zoomIn"),
      zoomOut: t("markdown.zoomOut"),
      resetView: t("markdown.resetView"),
      mermaidAriaLabel: t("markdown.mermaidAriaLabel"),
      errorMermaid: t("markdown.errorMermaid"),
      copyTable: t("markdown.copyTable"),
      copyTableAsMarkdown: t("markdown.copyTableAsMarkdown"),
      copyTableAsCsv: t("markdown.copyTableAsCsv"),
      copyTableAsTsv: t("markdown.copyTableAsTsv"),
      downloadTable: t("markdown.downloadTable"),
      downloadTableAsCsv: t("markdown.downloadTableAsCsv"),
      downloadTableAsMarkdown: t("markdown.downloadTableAsMarkdown"),
      imageNotAvailable: t("markdown.imageNotAvailable"),
      downloadImage: t("markdown.downloadImage"),
      openExternalLink: t("markdown.openExternalLink"),
      externalLinkWarning: t("markdown.externalLinkWarning"),
      close: t("markdown.close"),
      copyLink: t("markdown.copyLink"),
      copied: t("markdown.copied"),
      openLink: t("markdown.openLink"),
    }),
    [t],
  );
}

/** A file or snippet as one highlighted block, with Streamdown's copy and download buttons. */
export function HighlightedCode({ text, language }: { text: string; language: string }) {
  const translations = useStreamdownText();
  return (
    <Streamdown
      mode="static"
      plugins={diagramPlugins}
      className="chat-response"
      translations={translations}
    >
      {fence(text, language)}
    </Streamdown>
  );
}

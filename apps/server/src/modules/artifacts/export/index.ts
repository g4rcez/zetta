/** The downloads of an artifact in other formats: which ones its kind and content allow, and the file for one of them. */
import type { ArtifactKind } from "@zetta/db/schema/artifacts";
import { MAX_LOOK_BYTES, readLook } from "../look";
import { htmlToBlocks, markdownToBlocks, slidesOf, textToBlocks, type Block } from "./blocks";
import { toDocx } from "./docx";
import { toPdf } from "./pdf";
import { toPptx } from "./pptx";
import { themeOf } from "./theme";

export const EXPORT_FORMATS = ["docx", "pptx", "pdf"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const EXPORT_MIME = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
} as const satisfies Record<ExportFormat, string>;

/** Kinds that are a document: a page, Markdown or plain text. An image, a PDF, a table or a zip is already the file a person wants. */
export const convertible = (kind: ArtifactKind, size: number) =>
  (kind === "html" || kind === "markdown" || kind === "text") && size > 0 && size <= MAX_LOOK_BYTES;

const blocksOf = (kind: ArtifactKind, text: string): Block[] =>
  kind === "html"
    ? htmlToBlocks(text)
    : kind === "markdown"
      ? markdownToBlocks(text)
      : textToBlocks(text);
const formatsOf = (blocks: Block[]): ExportFormat[] =>
  blocks.length === 0 ? [] : slidesOf(blocks).length ? ["docx", "pptx", "pdf"] : ["docx", "pdf"];

/** The formats this artifact can be downloaded in. Empty for a kind with nothing to convert, and for a file with no text in it. */
export const exportFormats = (kind: ArtifactKind, text: string): ExportFormat[] =>
  convertible(kind, Buffer.byteLength(text)) ? formatsOf(blocksOf(kind, text)) : [];

/** The converted file, or nothing when this artifact is not offered in that format. */
export async function exportArtifact(
  format: ExportFormat,
  v: { kind: ArtifactKind; title: string; text: string },
): Promise<Uint8Array | undefined> {
  if (!convertible(v.kind, Buffer.byteLength(v.text))) return undefined;
  const blocks = blocksOf(v.kind, v.text);
  if (!formatsOf(blocks).includes(format)) return undefined;
  const theme = themeOf(readLook(v.text));
  const slides = slidesOf(blocks);
  if (format === "docx") return toDocx(blocks, theme, v.title);
  if (format === "pptx") return toPptx(slides, theme, v.title);
  return toPdf(blocks, theme, v.title, slides.length ? "slides" : "flow");
}

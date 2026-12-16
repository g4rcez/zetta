/** A Word document (`.docx`), written part by part: a zip of small XML files. Nothing in it points outside the file except the links a person can click. */
import { strToU8, zipSync } from "fflate";
import { type Block, type Run } from "./blocks";
import { xml, type Theme } from "./theme";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
/** Text width of an A4 page with 2.54 cm margins, in twentieths of a point. */
const TEXT_WIDTH = 9026;
const HEADING_SIZE = [36, 28, 24, 22] as const;

const fonts = (name: string) =>
  `<w:rFonts w:ascii="${xml(name)}" w:hAnsi="${xml(name)}" w:cs="${xml(name)}"/>`;

function styles(t: Theme) {
  const heading = (n: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${n === 1 ? 360 : 280}" w:after="120"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr>${fonts(t.headingFont)}<w:b/><w:color w:val="${t.heading}"/><w:sz w:val="${HEADING_SIZE[n - 1]}"/></w:rPr></w:style>`;
  return `${HEAD}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>${fonts(t.bodyFont)}<w:color w:val="${t.text}"/><w:sz w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rPr>${fonts(t.bodyFont)}<w:color w:val="${t.text}"/></w:rPr></w:style>${[1, 2, 3, 4].map(heading).join("")}<w:style w:type="paragraph" w:styleId="ListItem"><w:name w:val="List Item"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="${t.muted}"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr>${fonts("Courier New")}<w:sz w:val="18"/></w:rPr></w:style><w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${t.accent}"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`;
}

export function toDocx(blocks: Block[], theme: Theme, title: string): Uint8Array {
  const links: string[] = [];
  const text = (v: string) => `<w:t xml:space="preserve">${xml(v)}</w:t>`;
  const run = (r: Run) => {
    const props = [
      r.href ? '<w:rStyle w:val="Hyperlink"/>' : "",
      r.marks.includes("code") ? fonts("Courier New") : "",
      r.marks.includes("bold") ? "<w:b/>" : "",
      r.marks.includes("italic") ? "<w:i/>" : "",
      !r.href && r.marks.includes("link") ? `<w:color w:val="${theme.accent}"/>` : "",
    ].join("");
    const body = `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}${text(r.text)}</w:r>`;
    if (!r.href) return body;
    links.push(r.href);
    return `<w:hyperlink r:id="rLink${links.length}" w:history="1">${body}</w:hyperlink>`;
  };
  const para = (props: string, inner: string) =>
    `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}${inner}</w:p>`;
  const cell = (v: string, width: number, head: boolean) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${head ? `<w:shd w:val="clear" w:color="auto" w:fill="${theme.muted}"/>` : ""}</w:tcPr>${para('<w:spacing w:after="0"/>', `<w:r>${head ? "<w:rPr><w:b/></w:rPr>" : ""}${text(v)}</w:r>`)}</w:tc>`;
  const body = blocks
    .map((b) => {
      switch (b.type) {
        case "heading":
          return para(`<w:pStyle w:val="Heading${b.level}"/>`, b.runs.map(run).join(""));
        case "paragraph":
          return para("", b.runs.map(run).join(""));
        case "item": {
          const left = 720 + b.depth * 360;
          return para(
            `<w:pStyle w:val="ListItem"/><w:ind w:left="${left}" w:hanging="360"/>`,
            (b.marker ? `<w:r>${text(b.marker)}</w:r>` : "") +
              "<w:r><w:tab/></w:r>" +
              b.runs.map(run).join(""),
          );
        }
        case "code":
          return (
            b.text
              .split("\n")
              .map((l) => para('<w:pStyle w:val="Code"/>', `<w:r>${text(l)}</w:r>`))
              .join("") + para("", "")
          );
        case "rule":
          return para(
            `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="${theme.border}"/></w:pBdr>`,
            "",
          );
        case "table": {
          const cols = Math.max(b.head.length, ...b.rows.map((r) => r.length), 1);
          const width = Math.floor(TEXT_WIDTH / cols);
          const row = (cells: string[], head: boolean) =>
            `<w:tr>${Array.from({ length: cols }, (_, i) => cell(cells[i] ?? "", width, head)).join("")}</w:tr>`;
          const edge = (side: string) =>
            `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${theme.border}"/>`;
          return `<w:tbl><w:tblPr><w:tblW w:w="${width * cols}" w:type="dxa"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(edge).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(cols)}</w:tblGrid>${b.head.length ? row(b.head, true) : ""}${b.rows.map((r) => row(r, false)).join("")}</w:tbl>${para("", "")}`;
        }
        case "slide":
          return "";
      }
    })
    .join("");
  const background = theme.background ? `<w:background w:color="${theme.background}"/>` : "";
  const document = `${HEAD}<w:document xmlns:w="${W}" xmlns:r="${R}">${background}<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const rel = (id: string, type: string, target: string, external = "") =>
    `<Relationship Id="${id}" Type="${type}" Target="${xml(target)}"${external}/>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    "_rels/.rels": `${HEAD}<Relationships xmlns="${PKG}/relationships">${rel("rId1", `${R}/officeDocument`, "word/document.xml")}${rel("rId2", `${PKG}/relationships/metadata/core-properties`, "docProps/core.xml")}</Relationships>`,
    "docProps/core.xml": `${HEAD}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title></cp:coreProperties>`,
    "word/document.xml": document,
    "word/styles.xml": styles(theme),
    // A page colour is only drawn when the settings say so.
    "word/settings.xml": `${HEAD}<w:settings xmlns:w="${W}">${theme.background ? "<w:displayBackgroundShape/>" : ""}</w:settings>`,
    "word/_rels/document.xml.rels": `${HEAD}<Relationships xmlns="${PKG}/relationships">${rel("rId1", `${R}/styles`, "styles.xml")}${rel("rId2", `${R}/settings`, "settings.xml")}${links.map((href, i) => rel(`rLink${i + 1}`, `${R}/hyperlink`, href, ' TargetMode="External"')).join("")}</Relationships>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

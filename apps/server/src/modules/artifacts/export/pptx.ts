/** A presentation (`.pptx`): one slide per slide of the artifact, a title and its text, in the artifact's colours and fonts. */
import { strToU8, zipSync } from "fflate";
import { plain, type Block, type Run, type Slide } from "./blocks";
import { xml, type Theme } from "./theme";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
const NS = `xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"`;
const TYPE = "application/vnd.openxmlformats-officedocument.presentationml";
/** A 16:9 slide, in EMU (914400 to the inch). */
const WIDTH = 12_192_000;
const HEIGHT = 6_858_000;
const MARGIN = 640_080;
const TREE_HEAD =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const fill = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;

function themeXml(t: Theme) {
  const color = (name: string, value: string) =>
    `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`;
  const font = (name: string) =>
    `<a:latin typeface="${xml(name)}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  const line = (w: number) =>
    `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>`;
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  return `${HEAD}<a:theme xmlns:a="${A}" name="Artifact"><a:themeElements><a:clrScheme name="Artifact">${color("dk1", t.text)}${color("lt1", t.background ?? "FFFFFF")}${color("dk2", t.heading)}${color("lt2", t.muted)}${color("accent1", t.accent)}${color("accent2", t.heading)}${color("accent3", t.border)}${color("accent4", t.accent)}${color("accent5", t.heading)}${color("accent6", t.border)}${color("hlink", t.accent)}${color("folHlink", t.accent)}</a:clrScheme><a:fontScheme name="Artifact"><a:majorFont>${font(t.headingFont)}</a:majorFont><a:minorFont>${font(t.bodyFont)}</a:minorFont></a:fontScheme><a:fmtScheme name="Artifact"><a:fillStyleLst>${solid.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst><a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${solid.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

/** Smaller text for a fuller slide, so most slides fit without the reader's program having to shrink them. */
const bodySize = (blocks: Block[]) => {
  const lines = blocks.reduce(
    (n, b) =>
      n +
      (b.type === "code"
        ? b.text.split("\n").length
        : b.type === "table"
          ? b.rows.length + 1
          : "runs" in b
            ? Math.ceil(plain(b.runs).length / 80) + (b.type === "heading" ? 1 : 0)
            : 0),
    0,
  );
  return lines <= 8 ? 2000 : lines <= 12 ? 1600 : lines <= 18 ? 1200 : 1000;
};

export function toPptx(slides: Slide[], theme: Theme, title: string): Uint8Array {
  const run = (r: Run, size: number, color: string, font: string, bold = false) =>
    `<a:r><a:rPr lang="en-US" sz="${size}"${bold || r.marks.includes("bold") ? ' b="1"' : ""}${r.marks.includes("italic") ? ' i="1"' : ""}${r.marks.includes("link") ? ' u="sng"' : ""} dirty="0">${fill(r.marks.includes("link") ? theme.accent : color)}<a:latin typeface="${xml(r.marks.includes("code") ? "Courier New" : font)}"/></a:rPr><a:t>${xml(r.text)}</a:t></a:r>`;
  const para = (inner: string, indent = 0, after = 600) =>
    `<a:p><a:pPr marL="${indent}" indent="0"><a:spcAft><a:spcPts val="${after}"/></a:spcAft><a:buNone/></a:pPr>${inner}</a:p>`;
  const word = (text: string): Run => ({ text, marks: [] });
  const box = (
    id: number,
    name: string,
    y: number,
    height: number,
    paragraphs: string,
    anchor: string,
  ) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${MARGIN}" y="${y}"/><a:ext cx="${WIDTH - 2 * MARGIN}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
  const slide = (s: Slide) => {
    const size = bodySize(s.blocks);
    const body = s.blocks
      .map((b) => {
        switch (b.type) {
          case "heading":
            return para(
              b.runs
                .map((r) => run(r, size + 200, theme.heading, theme.headingFont, true))
                .join(""),
            );
          case "paragraph":
            return para(b.runs.map((r) => run(r, size, theme.text, theme.bodyFont)).join(""));
          case "item":
            return para(
              run(word(b.marker ? `${b.marker} ` : "   "), size, theme.accent, theme.bodyFont) +
                b.runs.map((r) => run(r, size, theme.text, theme.bodyFont)).join(""),
              b.depth * 342_900,
              300,
            );
          case "code":
            return b.text
              .split("\n")
              .map((l) =>
                para(
                  run(word(l || " "), Math.max(size - 400, 900), theme.text, "Courier New"),
                  0,
                  0,
                ),
              )
              .join("");
          case "table":
            return [b.head, ...b.rows]
              .filter((r) => r.length)
              .map((r, i) =>
                para(
                  run(
                    word(r.join("   |   ")),
                    size,
                    theme.text,
                    theme.bodyFont,
                    i === 0 && b.head.length > 0,
                  ),
                  0,
                  200,
                ),
              )
              .join("");
          default:
            return "";
        }
      })
      .join("");
    const heading = s.title
      .map((r) => run(r, 3200, theme.heading, theme.headingFont, true))
      .join("");
    const bar = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${MARGIN}" y="1645920"/><a:ext cx="1097280" cy="54864"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill(theme.accent)}<a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
    const background = `<p:bg><p:bgPr>${fill(theme.background ?? "FFFFFF")}<a:effectLst/></p:bgPr></p:bg>`;
    return `${HEAD}<p:sld ${NS}><p:cSld>${background}<p:spTree>${TREE_HEAD}${box(2, "Title", 457_200, 1_097_280, para(heading || run(word(" "), 3200, theme.heading, theme.headingFont), 0, 0), "b")}${bar}${box(4, "Content", 1_920_240, HEIGHT - 1_920_240 - 457_200, body || para(""), "t")}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  };
  const rels = (items: [type: string, target: string][]) =>
    `${HEAD}<Relationships xmlns="${PKG}/relationships">${items.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${type}" Target="${target}"/>`).join("")}</Relationships>`;
  const level = (n: number, size: number) =>
    `<a:lvl${n}pPr marL="0" indent="0" algn="l"><a:buNone/><a:defRPr sz="${size}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl${n}pPr>`;
  const text = `<p:txStyles><p:titleStyle>${level(1, 3200)}</p:titleStyle><p:bodyStyle>${level(1, 1800)}</p:bodyStyle><p:otherStyle>${level(1, 1800)}</p:otherStyle></p:txStyles>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="${TYPE}.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${TYPE}.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${TYPE}.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${TYPE}.slide+xml"/>`).join("")}</Types>`,
    "_rels/.rels": rels([
      [`${R}/officeDocument`, "ppt/presentation.xml"],
      [`${PKG}/relationships/metadata/core-properties`, "docProps/core.xml"],
    ]),
    "docProps/core.xml": `${HEAD}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title></cp:coreProperties>`,
    "ppt/presentation.xml": `${HEAD}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${WIDTH}" cy="${HEIGHT}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels([
      [`${R}/slideMaster`, "slideMasters/slideMaster1.xml"],
      [`${R}/theme`, "theme/theme1.xml"],
      ...slides.map((_, i): [string, string] => [`${R}/slide`, `slides/slide${i + 1}.xml`]),
    ]),
    "ppt/theme/theme1.xml": themeXml(theme),
    "ppt/slideMasters/slideMaster1.xml": `${HEAD}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${TREE_HEAD}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>${text}</p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": rels([
      [`${R}/slideLayout`, "../slideLayouts/slideLayout1.xml"],
      [`${R}/theme`, "../theme/theme1.xml"],
    ]),
    "ppt/slideLayouts/slideLayout1.xml": `${HEAD}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${TREE_HEAD}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels([
      [`${R}/slideMaster`, "../slideMasters/slideMaster1.xml"],
    ]),
  };
  slides.forEach((s, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = slide(s);
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = rels([
      [`${R}/slideLayout`, "../slideLayouts/slideLayout1.xml"],
    ]);
  });
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

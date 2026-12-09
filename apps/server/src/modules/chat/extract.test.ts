import { zipSync, strToU8 } from "fflate";
import { describe, expect, test } from "bun:test";
import { DocumentError, documentKind, extractDocument, MAX_TEXT_BYTES } from "./extract";

/** A one-page-per-string PDF with real text, built here so the test needs no file. */
function pdfOf(pages: string[]) {
  const objs: string[] = [];
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ");
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  const font = 3 + pages.length * 2;
  pages.forEach((text, i) => {
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`,
    );
    const stream = `BT /F1 14 Tf 20 150 Td (${text}) Tj ET`;
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let out = "%PDF-1.4\n";
  const at: number[] = [];
  objs.forEach((o, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return strToU8(out);
}

const ct = (extra: string) => `<?xml version="1.0"?><Types xmlns="x">${extra}</Types>`;
const docxOf = (body: string) =>
  zipSync({
    "[Content_Types].xml": strToU8(ct("")),
    "word/document.xml": strToU8(
      `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`,
    ),
  });

/** A Word file whose body is exactly `xml`, with no wrapping tags a hostile file would not need. */
const rawDocx = (xml: string) => zipSync({ "word/document.xml": strToU8(xml) });
const xlsxOf = (parts: { workbook?: string; shared?: string; sheet: string }) =>
  zipSync({
    "xl/workbook.xml": strToU8(parts.workbook ?? `<workbook><sheets></sheets></workbook>`),
    "xl/sharedStrings.xml": strToU8(parts.shared ?? `<sst></sst>`),
    "xl/worksheets/sheet1.xml": strToU8(
      `<worksheet><sheetData>${parts.sheet}</sheetData></worksheet>`,
    ),
  });

/** How long reading a document takes, whether it answers or is refused with a sentence. Any other error is a failure. */
async function timeToAnswer(bytes: Uint8Array, kind: "docx" | "pptx" | "xlsx") {
  const start = performance.now();
  try {
    await extractDocument(bytes, kind);
  } catch (e) {
    if (!(e instanceof DocumentError)) throw e;
  }
  return performance.now() - start;
}

describe("documentKind", () => {
  test("the extension decides, the reported type is the fallback, anything else is not a document", () => {
    expect(documentKind("Report.PDF")).toBe("pdf");
    expect(documentKind("a.docx")).toBe("docx");
    expect(documentKind("table.tsv")).toBe("tsv");
    expect(documentKind("noext", "application/pdf")).toBe("pdf");
    expect(documentKind("notes.txt", "text/plain")).toBeUndefined();
    expect(documentKind("image.png", "image/png")).toBeUndefined();
  });
});

describe("extractDocument", () => {
  test("a PDF gives its text page by page", async () => {
    const r = await extractDocument(pdfOf(["Quarterly sales grew", "Second page here"]), "pdf");
    expect(r.text).toContain("--- Page 1 ---");
    expect(r.text).toContain("Quarterly sales grew");
    expect(r.text).toContain("--- Page 2 ---");
    expect(r.text).toContain("Second page here");
    expect(r.truncated).toBe(false);
  });

  test("a PDF with more pages than the limit is read up to it, and says so", async () => {
    const r = await extractDocument(
      pdfOf(Array.from({ length: 205 }, (_, i) => `page number ${i + 1}`)),
      "pdf",
    );
    expect(r.text).toContain("page number 200");
    expect(r.text).not.toContain("page number 201");
    expect(r.truncated).toBe(true);
    expect(r.note).toContain("first 200 of 205 pages");
  });

  test("a PDF with no text (a scan) or damaged bytes is refused with a sentence", async () => {
    await expect(extractDocument(pdfOf([""]), "pdf")).rejects.toMatchObject({ code: "EMPTY" });
    await expect(extractDocument(strToU8("%PDF-1.4 nope"), "pdf")).rejects.toMatchObject({
      code: "UNREADABLE",
    });
    await expect(extractDocument(strToU8("not a pdf at all"), "pdf")).rejects.toMatchObject({
      code: "UNSUPPORTED",
    });
  });

  test("a Word document gives paragraphs, tabs, line breaks and table rows", async () => {
    const r = await extractDocument(
      docxOf(
        `<w:p><w:r><w:t>Title &amp; more</w:t></w:r></w:p><w:p><w:r><w:t>One</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>Two</w:t></w:r><w:br/><w:r><w:t>Three</w:t></w:r></w:p>` +
          `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
      ),
      "docx",
    );
    expect(r.text).toContain("Title & more");
    expect(r.text).toContain("One\tTwo\nThree");
    expect(r.text).toMatch(/A1\s+B1/);
  });

  test("a PowerPoint file gives each slide under its number, in order", async () => {
    const slide = (t: string) =>
      `<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:sld>`;
    const bytes = zipSync({
      "ppt/slides/slide10.xml": strToU8(slide("ten")),
      "ppt/slides/slide2.xml": strToU8(slide("two")),
      "ppt/slides/slide1.xml": strToU8(slide("one")),
    });
    const r = await extractDocument(bytes, "pptx");
    expect(r.text.indexOf("Slide 1 ---\none")).toBeGreaterThanOrEqual(0);
    expect(r.text.indexOf("Slide 2")).toBeGreaterThan(r.text.indexOf("Slide 1"));
    expect(r.text.indexOf("Slide 10")).toBeGreaterThan(r.text.indexOf("Slide 2"));
  });

  test("an Excel file gives each sheet as tab-separated rows, with shared and inline strings, numbers and gaps", async () => {
    const bytes = zipSync({
      "xl/workbook.xml": strToU8(
        `<workbook><sheets><sheet name="Sales" sheetId="1"/><sheet name="Notes" sheetId="2"/></sheets></workbook>`,
      ),
      "xl/sharedStrings.xml": strToU8(
        `<sst><si><t>Region</t></si><si><t>North &amp; East</t></si></sst>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Total</t></is></c></row>` +
          `<row r="2"><c r="A2" t="s"><v>1</v></c><c r="C2"><v>42</v></c></row></sheetData></worksheet>`,
      ),
      "xl/worksheets/sheet2.xml": strToU8(
        `<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>hello</v></c></row></sheetData></worksheet>`,
      ),
    });
    const r = await extractDocument(bytes, "xlsx");
    expect(r.text).toContain("## Sales\nRegion\tTotal\nNorth & East\t\t42");
    expect(r.text).toContain("## Notes\nhello");
  });

  test("a CSV and a TSV come through as the text they are; a binary one is refused", async () => {
    const csv = await extractDocument(new TextEncoder().encode("﻿name,qty\nbolts,12\n"), "csv");
    expect(csv.text).toBe("name,qty\nbolts,12");
    await expect(extractDocument(new Uint8Array([1, 2, 0, 3]), "csv")).rejects.toMatchObject({
      code: "UNSUPPORTED",
    });
  });

  test("a zip with too many parts, a file that is not the type it says, and text over 256 KB are handled", async () => {
    const many = zipSync(
      Object.fromEntries(
        Array.from({ length: 450 }, (_, i) => [
          `ppt/slides/slide${i + 1}.xml`,
          strToU8("<a:t>x</a:t>"),
        ]),
      ),
    );
    await expect(extractDocument(many, "pptx")).rejects.toMatchObject({ code: "TOO_BIG" });
    await expect(extractDocument(strToU8("plain text"), "docx")).rejects.toMatchObject({
      code: "UNSUPPORTED",
    });
    await expect(
      extractDocument(zipSync({ "other.txt": strToU8("x") }), "docx"),
    ).rejects.toBeInstanceOf(DocumentError);
    const big = await extractDocument(
      new TextEncoder().encode(`${"x".repeat(300)}\n`.repeat(1500)),
      "csv",
    );
    expect(new TextEncoder().encode(big.text).length).toBeLessThanOrEqual(MAX_TEXT_BYTES);
    expect(big.truncated).toBe(true);
    expect(big.note).toContain("256 KB");
  });
});

describe("extractDocument on malformed markup", () => {
  const BUDGET_MS = 2000;
  const cases: [string, () => Uint8Array, "docx" | "xlsx"][] = [
    [
      "many opening angle brackets and no closing one",
      () => rawDocx("<w:p>" + "<".repeat(100_000)),
      "docx",
    ],
    ["many line-break tags that never close", () => rawDocx("<w:br ".repeat(40_000)), "docx"],
    [
      "many shared-string openers",
      () => xlsxOf({ shared: "<si ".repeat(50_000), sheet: "" }),
      "xlsx",
    ],
    ["many row openers", () => xlsxOf({ sheet: "<row ".repeat(50_000) }), "xlsx"],
    [
      "many cell openers inside a row",
      () => xlsxOf({ sheet: `<row>${"<c ".repeat(60_000)}</row>` }),
      "xlsx",
    ],
    [
      "many value openers inside a cell",
      () => xlsxOf({ sheet: `<row><c r="A1">${"<v>".repeat(80_000)}</c></row>` }),
      "xlsx",
    ],
    [
      "many text openers inside an inline-string cell",
      () => xlsxOf({ sheet: `<row><c r="A1" t="inlineStr">${"<t ".repeat(60_000)}</c></row>` }),
      "xlsx",
    ],
    [
      "many sheet openers in the workbook",
      () => xlsxOf({ workbook: "<sheet ".repeat(30_000), sheet: "<row/>" }),
      "xlsx",
    ],
  ];
  for (const [name, build, kind] of cases) {
    test(`${name} is answered quickly`, async () => {
      const bytes = build();
      expect(await timeToAnswer(bytes, kind)).toBeLessThan(BUDGET_MS);
    }, 8000);
  }

  test("text before an unclosed tag is kept and nothing is lost on a lone bracket", async () => {
    const r = await extractDocument(
      rawDocx("<w:p><w:r><w:t>a &lt; b</w:t></w:r></w:p>1 < 2"),
      "docx",
    );
    expect(r.text).toBe("a < b\n1 < 2");
  });

  test("a cell whose value tag never closes reads as empty, and the next cell is still read", async () => {
    const r = await extractDocument(
      xlsxOf({
        sheet: `<row><c r="A1"><v>1</c><c r="B1"><v>2</v></c></row>`,
      }),
      "xlsx",
    );
    expect(r.text).toContain("\t2");
  });
});

describe("extractDocument with a zip that misreports its size", () => {
  /** A one-file zip whose real content is `real` bytes, with the size in both headers changed to `declared`. */
  function liar(name: string, real: number, declared: number) {
    const zip = zipSync({ [name]: new Uint8Array(real) });
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let central = zip.length - 22;
    while (central > 0 && view.getUint32(central, true) !== 0x02014b50) central--;
    view.setUint32(central + 24, declared, true);
    view.setUint32(22, declared, true);
    return zip;
  }

  test("what really unpacks is counted, not what the archive says", async () => {
    const bytes = liar("word/document.xml", 120 * 1024 * 1024, 100);
    const before = process.memoryUsage().rss;
    const start = performance.now();
    await expect(extractDocument(bytes, "docx")).rejects.toMatchObject({ code: "TOO_BIG" });
    expect(performance.now() - start).toBeLessThan(5000);
    expect(process.memoryUsage().rss - before).toBeLessThan(200 * 1024 * 1024);
  }, 30000);

  test("an honest archive under the limit is still read", async () => {
    const r = await extractDocument(
      zipSync({ "word/document.xml": strToU8(`<w:p><w:t>${"abc ".repeat(1000)}</w:t></w:p>`) }),
      "docx",
    );
    expect(r.text.startsWith("abc abc")).toBe(true);
  });
});

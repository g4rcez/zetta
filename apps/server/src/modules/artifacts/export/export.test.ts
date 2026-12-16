import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import { extractText } from "unpdf";
import { ARTIFACT_KINDS } from "@zetta/db/schema/artifacts";
import { withLook } from "../look";
import { htmlToBlocks, markdownToBlocks, slidesOf } from "./blocks";
import { exportArtifact, exportFormats } from "./index";

const PAGE = `<!doctype html><html><head><title>Not text</title><style>h1{color:red}</style></head><body><div class="page">
<h1>Quarterly <em>results</em></h1><p>Revenue grew <strong>12%</strong>, see <a href="https://example.invalid/report">the report</a>.</p>
<ul><li>First point<ul><li>Nested point</li></ul></li><li><p>Loose point</p></li></ul>
<table><tr><th>Month</th><th>Sales</th></tr><tr><td>Jan</td><td>10</td></tr></table>
<pre><code>const a = 1;</code></pre></div></body></html>`;
const DECK = `<section><h1>Opening slide</h1><p>Welcome</p></section><section><h2>Second slide</h2><ul><li>A point</li></ul></section>`;
const LOOK = {
  heading: "#1e3a5f",
  accent: "#b45309",
  background: "#fdf6e3",
  headingFont: "Georgia",
} as const;

const files = (zip: Uint8Array) =>
  Object.fromEntries(Object.entries(unzipSync(zip)).map(([k, v]) => [k, strFromU8(v)]));
const make = async (
  format: "docx" | "pptx" | "pdf",
  text: string,
  kind: "html" | "markdown" | "text" = "html",
) => (await exportArtifact(format, { kind, title: "Results", text }))!;
const pdfText = async (bytes: Uint8Array) =>
  (await extractText(new Uint8Array(bytes), { mergePages: true })).text.replace(/\s+/g, " ");
const ascii = (b: Uint8Array, n = 5) => new TextDecoder().decode(b.slice(0, n));

describe("what an artifact can be downloaded as", () => {
  test("a page and Markdown become a document and a PDF; slides only when it is a presentation", () => {
    expect(exportFormats("html", PAGE)).toEqual(["docx", "pdf"]);
    expect(exportFormats("markdown", "# Title\n\nSome text")).toEqual(["docx", "pdf"]);
    expect(exportFormats("text", "Just words")).toEqual(["docx", "pdf"]);
    expect(exportFormats("html", DECK)).toEqual(["docx", "pptx", "pdf"]);
    expect(
      exportFormats("markdown", "# One\n\na\n\n---\n\n# Two\n\nb\n\n---\n\n# Three\n\nc"),
    ).toEqual(["docx", "pptx", "pdf"]);
    // A rule inside a report does not make it a presentation.
    expect(exportFormats("markdown", "# One\n\ntext\n\n---\n\nmore text")).toEqual(["docx", "pdf"]);
  });
  test("a kind with nothing to convert offers nothing, and so does a file with no text", async () => {
    for (const kind of ARTIFACT_KINDS.filter((k) => !["html", "markdown", "text"].includes(k)))
      expect(exportFormats(kind, "a,b\n1,2")).toEqual([]);
    expect(exportFormats("html", "<script>only()</script>")).toEqual([]);
    expect(await exportArtifact("pdf", { kind: "csv", title: "T", text: "a,b" })).toBeUndefined();
    expect(await exportArtifact("pptx", { kind: "html", title: "T", text: PAGE })).toBeUndefined();
    expect(exportFormats("html", `<p>${"x".repeat(2 * 1024 * 1024)}</p>`)).toEqual([]);
  });
});

describe("the converted files", () => {
  test("docx is a zip with the Word parts, and the headings, text, list and table are in it", async () => {
    const bytes = await make("docx", PAGE);
    expect(ascii(bytes, 2)).toBe("PK");
    const f = files(bytes);
    expect(Object.keys(f)).toEqual(
      expect.arrayContaining([
        "[Content_Types].xml",
        "_rels/.rels",
        "word/document.xml",
        "word/styles.xml",
      ]),
    );
    expect(f["[Content_Types].xml"]).toContain("wordprocessingml.document.main+xml");
    const doc = f["word/document.xml"]!;
    expect(doc).toMatch(
      /<w:pStyle w:val="Heading1"\/><\/w:pPr><w:r><w:t xml:space="preserve">Quarterly <\/w:t>/,
    );
    expect(doc).toContain("<w:b/>");
    expect(doc).toContain(">12%<");
    expect(doc).toContain(">First point<");
    expect(doc).toContain(">Nested point<");
    expect(doc).toContain("<w:tbl>");
    expect(doc).toContain(">Sales<");
    expect(doc).toContain(">const a = 1;<");
    // What is not text stays out: the <title>, the stylesheet.
    expect(doc).not.toContain("Not text");
    expect(doc).not.toContain("color:red");
    // A link stays a link a person can click.
    expect(f["word/_rels/document.xml.rels"]).toContain(
      'Target="https://example.invalid/report" TargetMode="External"',
    );
    expect(f["docProps/core.xml"]).toContain("<dc:title>Results</dc:title>");
  });
  test("pptx is a zip with one slide part per slide, the title and the text", async () => {
    const bytes = await make("pptx", DECK);
    expect(ascii(bytes, 2)).toBe("PK");
    const f = files(bytes);
    expect(f["[Content_Types].xml"]).toContain("presentationml.presentation.main+xml");
    expect(Object.keys(f).filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))).toEqual([
      "ppt/slides/slide1.xml",
      "ppt/slides/slide2.xml",
    ]);
    expect(f["ppt/presentation.xml"]!.match(/<p:sldId /g)).toHaveLength(2);
    expect(f["ppt/slides/slide1.xml"]).toContain("<a:t>Opening slide</a:t>");
    expect(f["ppt/slides/slide1.xml"]).toContain("<a:t>Welcome</a:t>");
    expect(f["ppt/slides/slide2.xml"]).toContain("<a:t>Second slide</a:t>");
    expect(f["ppt/slides/slide2.xml"]).toContain("<a:t>A point</a:t>");
    for (const part of [
      "ppt/theme/theme1.xml",
      "ppt/slideMasters/slideMaster1.xml",
      "ppt/slideLayouts/slideLayout1.xml",
    ])
      expect(f[part]).toBeDefined();
  });
  test("pdf opens as a PDF with the text inside, one page per slide for a presentation", async () => {
    const bytes = await make("pdf", PAGE);
    expect(ascii(bytes)).toBe("%PDF-");
    const text = await pdfText(bytes);
    expect(text).toContain("Quarterly results");
    expect(text).toContain("First point");
    expect(text).toContain("Sales");
    const deck = await extractText(new Uint8Array(await make("pdf", DECK)), { mergePages: false });
    expect(deck.totalPages).toBe(2);
    expect(deck.text[1]).toContain("Second slide");
  });
  test("Markdown and plain text convert too, and text the PDF fonts cannot draw does not break it", async () => {
    const md =
      "---\ntitle: hidden\n---\n# Relatório\n\nAção e coração → fim 😀 日本\n\n- um\n- dois\n";
    expect(files(await make("docx", md, "markdown"))["word/document.xml"]).toContain(">Relatório<");
    expect(files(await make("docx", md, "markdown"))["word/document.xml"]).not.toContain("hidden");
    expect(await pdfText(await make("pdf", md, "markdown"))).toContain("Ação e coração -> fim");
    expect(files(await make("docx", "One line\n\nAnother", "text"))["word/document.xml"]).toContain(
      ">Another<",
    );
  });
});

describe("the look in a download", () => {
  test("changes the colours and the heading font of every format", async () => {
    const styled = withLook(PAGE, LOOK);
    const plain = files(await make("docx", PAGE));
    const docx = files(await make("docx", styled));
    expect(docx["word/styles.xml"]).toContain('<w:color w:val="1E3A5F"/>');
    expect(docx["word/styles.xml"]).toContain('w:ascii="Georgia"');
    expect(docx["word/document.xml"]).toContain('<w:background w:color="FDF6E3"/>');
    expect(plain["word/styles.xml"]).not.toContain("1E3A5F");
    expect(plain["word/styles.xml"]).not.toContain("Georgia");
    expect(plain["word/document.xml"]).not.toContain("<w:background");
    // The look line itself is never text of the document.
    expect(docx["word/document.xml"]).not.toContain("zetta:look");

    const deck = files(await make("pptx", withLook(DECK, LOOK)));
    expect(deck["ppt/slides/slide1.xml"]).toContain('<a:srgbClr val="1E3A5F"/>');
    expect(deck["ppt/slides/slide1.xml"]).toContain('<a:latin typeface="Georgia"/>');
    expect(deck["ppt/slides/slide1.xml"]).toContain(
      '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FDF6E3"/>',
    );
    expect(files(await make("pptx", DECK))["ppt/slides/slide1.xml"]).not.toContain("1E3A5F");

    const pdf = new TextDecoder("latin1").decode(await make("pdf", styled));
    const base = new TextDecoder("latin1").decode(await make("pdf", PAGE));
    expect(pdf).toContain("Times-Bold");
    expect(base).not.toContain("Times-Bold");
    expect(base).toContain("Helvetica-Bold");
  });
});

describe("untrusted content", () => {
  const real = globalThis.fetch;
  let fetched: string[] = [];
  beforeEach(() => {
    fetched = [];
    globalThis.fetch = (async (input: unknown) => {
      fetched.push(String(input));
      throw new Error("no network in a converter");
    }) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = real;
  });
  const HOSTILE = `<html><head><link rel="stylesheet" href="https://tracker.invalid/a.css"><script src="https://tracker.invalid/a.js"></script>
<script>fetch("https://tracker.invalid/run")</script><style>@import url(https://tracker.invalid/b.css);body{background:url(https://tracker.invalid/c.png)}</style></head>
<body><h1>Report</h1><img src="https://tracker.invalid/pixel.png" alt="chart"><img src="file:///etc/hosts"><iframe src="file:///etc/passwd"></iframe>
<object data="https://tracker.invalid/o"></object><a href="javascript:alert(1)">bad link</a><a href="file:///etc/passwd">local link</a>
<p onclick="steal()">Body text</p></body></html>`;
  test("nothing a page points at is fetched, run or read, in any format", async () => {
    const md = `# Report\n\n![chart](https://tracker.invalid/pixel.png)\n\n<script>fetch("https://tracker.invalid/run")</script>\n\n<img src="file:///etc/hosts">\n\ntext`;
    const outputs = [
      ...Object.values(files(await make("docx", HOSTILE))),
      ...Object.values(files(await make("docx", md, "markdown"))),
      ...Object.values(
        files(await make("pptx", `<section>${HOSTILE}</section><section><h1>Two</h1></section>`)),
      ),
      new TextDecoder("latin1").decode(await make("pdf", HOSTILE)),
    ];
    expect(fetched).toEqual([]);
    for (const out of outputs) {
      expect(out).not.toContain("tracker.invalid");
      expect(out).not.toContain("/etc/");
      expect(out).not.toContain("javascript:");
      expect(out).not.toContain("steal()");
      // Nothing from the machine's own files leaked in.
      expect(out).not.toContain("localhost");
    }
    // An image leaves only its alt text; a link with an unsafe address keeps its words and loses the address.
    const doc = files(await make("docx", HOSTILE))["word/document.xml"]!;
    expect(doc).toContain("[chart]");
    expect(doc).toContain("bad link");
    expect(files(await make("docx", HOSTILE))["word/_rels/document.xml.rels"]).not.toContain(
      "hyperlink",
    );
  });
  test("text is escaped in the XML of a document", async () => {
    const doc = files(await make("docx", '<p>a &lt;w:evil/&gt; &amp; "b"</p>'))[
      "word/document.xml"
    ]!;
    expect(doc).toContain("a &lt;w:evil/&gt; &amp; &quot;b&quot;");
  });
});

describe("blocks", () => {
  test("a list keeps its order, depth and numbers", () => {
    const blocks = htmlToBlocks("<ol><li>One<ul><li>Inner</li></ul></li><li>Two</li></ol>");
    expect(blocks).toMatchObject([
      { type: "item", depth: 0, marker: "1." },
      { type: "item", depth: 1, marker: "•" },
      { type: "item", depth: 0, marker: "2." },
    ]);
  });
  test("slides come from sections, with the first heading as the title", () => {
    const slides = slidesOf(htmlToBlocks(DECK));
    expect(slides.map((s) => s.title.map((r) => r.text).join(""))).toEqual([
      "Opening slide",
      "Second slide",
    ]);
    expect(slidesOf(markdownToBlocks("# A\n\nplain report"))).toEqual([]);
  });
});

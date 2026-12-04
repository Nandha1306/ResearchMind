import assert from "node:assert";
import { test, describe, before } from "node:test";
import "./helpers/test-env";
import {
  applyCitations,
  assembleReview,
  assignLabels,
  baseLabel,
  buildComparisonTable,
  buildReferences,
  surname,
  tableCell,
  verifyQuotes,
  TABLE_CELL_MAX_CHARS,
  type ReviewPaper,
} from "../services/ai-service/src/review/review-format";
import { splitIntoParts } from "../services/ai-service/src/review/paper-reader";
import { paperCardSchema, themesSchema, type PaperCard } from "../services/ai-service/src/review/review.schemas";
import { generateReviewSchema } from "../packages/validation/schemas/ai.schema";

/*
 * Phase 6, PR 1: the deterministic parts of the literature review -- what
 * the server builds itself instead of the LLM. Pure functions; no services.
 */

process.env.XAI_API_KEY ||= "gsk_test_key_for_unit_tests";

const card = (overrides: Partial<PaperCard> = {}): PaperCard =>
  paperCardSchema.parse({ title: "A Study", authors: [], year: "", ...overrides });

const paper = (paperId: string, label: string, overrides: Partial<ReviewPaper> = {}, cardOverrides: Partial<PaperCard> = {}): ReviewPaper => ({
  paperId,
  documentId: "665f1c2b9d3e4a00cccc0001",
  fileTitle: "file.pdf",
  card: card(cardOverrides),
  coverage: "full",
  label,
  ...overrides,
});

describe("citation labels", () => {
  test("surname from 'R. Kumar', 'Kumar, R.' and 'Rajesh Kumar'", () => {
    assert.strictEqual(surname("R. Kumar"), "Kumar");
    assert.strictEqual(surname("Kumar, R."), "Kumar");
    assert.strictEqual(surname("  Rajesh   Kumar "), "Kumar");
  });

  test("one, two and three or more authors; the year is a four-digit year or n.d.", () => {
    assert.strictEqual(baseLabel(card({ authors: ["R. Kumar"], year: "2023" }), "f.pdf"), "Kumar, 2023");
    assert.strictEqual(baseLabel(card({ authors: ["A. Lee", "B. Park"], year: "Published 2021" }), "f.pdf"), "Lee and Park, 2021");
    assert.strictEqual(baseLabel(card({ authors: ["A. Kumar", "B. Lee", "C. Park"], year: "2019" }), "f.pdf"), "Kumar et al., 2019");
    assert.strictEqual(baseLabel(card({ authors: ["A. Kumar"], year: "recent" }), "f.pdf"), "Kumar, n.d.");
  });

  test("no authors: the (shortened) title, or the file name when the card has no title", () => {
    assert.strictEqual(baseLabel(card({ title: "Deep Learning for Crops", year: "2020" }), "f.pdf"), "Deep Learning for Crops, 2020");
    assert.strictEqual(baseLabel(card({ title: "" }), "crops-paper.pdf"), "crops-paper.pdf, n.d.");
    assert.match(baseLabel(card({ title: "x".repeat(80) }), "f.pdf"), /^x{50}…, n\.d\.$/);
  });

  test("papers that would share a label get a, b, ... after the year", () => {
    const labels = assignLabels([
      { card: card({ authors: ["A. Kumar", "B", "C"], year: "2023" }), fileTitle: "1" },
      { card: card({ authors: ["Lee"], year: "2021" }), fileTitle: "2" },
      { card: card({ authors: ["R. Kumar", "D", "E"], year: "2023" }), fileTitle: "3" },
    ]);
    assert.deepStrictEqual(labels, ["Kumar et al., 2023a", "Lee, 2021", "Kumar et al., 2023b"]);
  });
});

describe("[P#] markers -> citations", () => {
  const labels = new Map([
    ["P1", "Kumar et al., 2023"],
    ["P2", "Lee, 2021"],
  ]);

  test("known ids become labels; groups with commas or semicolons; case and spacing tolerated", () => {
    const out = applyCitations("CNNs reached 94% [P1]. Both used images [P1, P2]. SVMs were weaker [ p2 ; P1 ].", labels);
    assert.strictEqual(
      out.text,
      "CNNs reached 94% [Kumar et al., 2023]. Both used images [Kumar et al., 2023; Lee, 2021]. SVMs were weaker [Lee, 2021; Kumar et al., 2023]."
    );
    assert.deepStrictEqual(out.cited.sort(), ["P1", "P2"]);
    assert.deepStrictEqual(out.removed, []);
  });

  test("ids that are not in the review are removed (alone: the whole bracket goes) and reported", () => {
    const out = applyCitations("A claim [P9]. Another [P1, P7].", labels);
    assert.strictEqual(out.text, "A claim. Another [Kumar et al., 2023].");
    assert.deepStrictEqual(out.removed.sort(), ["P7", "P9"]);
  });

  test("other brackets are left alone; label characters cannot break the Markdown", () => {
    const odd = new Map([["P1", "O_Brien [x], 2020"]]);
    const out = applyCitations("See [Figure 2] and [P1].", odd);
    assert.strictEqual(out.text, "See [Figure 2] and [O\\_Brien \\[x\\], 2020].");
  });
});

describe("comparison table and references", () => {
  test("one row per paper; empty fields read 'Not stated'; | and newlines cannot break the table", () => {
    const table = buildComparisonTable([
      paper("P1", "Kumar et al., 2023", {}, { method: "CNN | ResNet-50\nfine-tuned", dataset: "PlantVillage", results: "94% accuracy", limitations: "" }),
      paper("P2", "Lee, 2021", {}, { method: "SVM" }),
    ]);
    const lines = table.split("\n");
    assert.strictEqual(lines[0], "| Paper | Method | Dataset | Key results | Limitations |");
    assert.strictEqual(lines.length, 4, "header, separator, two rows; no notes for full coverage");
    assert.strictEqual(lines[2], "| Kumar et al., 2023 | CNN \\| ResNet-50 fine-tuned | PlantVillage | 94% accuracy | Not stated |");
    assert.strictEqual(lines[3].split(/(?<!\\)\|/).length, 7, "exactly five cells");
  });

  test("long cells are shortened; partial and capped papers are marked and explained", () => {
    assert.ok(tableCell("y".repeat(500)).length <= TABLE_CELL_MAX_CHARS + 1);
    const table = buildComparisonTable([
      paper("P1", "A, 2020", { coverage: "partial" }),
      paper("P2", "B, 2021", { coverage: "capped" }),
    ]);
    assert.match(table, /\| A, 2020 † \|/);
    assert.match(table, /\| B, 2021 ‡ \|/);
    assert.match(table, /† Only the beginning of this paper could be read/);
    assert.match(table, /‡ This paper is very long/);
  });

  test("references come from the cards, sorted by label; a missing title is flagged as the file name", () => {
    const refs = buildReferences([
      paper("P1", "Lee, 2021", {}, { authors: ["A. Lee"], year: "2021", title: "SVMs for leaves", venue: "IEEE Access" }),
      paper("P2", "Kumar, 2023", { fileTitle: "kumar.pdf" }, { authors: ["R. Kumar"], year: "2023", title: "" }),
    ]).split("\n");
    assert.strictEqual(refs[0], "- **[Kumar, 2023]** R. Kumar (2023). *kumar.pdf*. (title taken from the file name)");
    assert.strictEqual(refs[1], "- **[Lee, 2021]** A. Lee (2021). *SVMs for leaves*. IEEE Access.");
  });

  test("the review has numbered sections in a fixed order", () => {
    const md = assembleReview({
      title: "Literature Review",
      introduction: "Intro.",
      sections: [{ key: "t1", title: "CNN methods", body: "Body." }],
      table: "| t |",
      researchGaps: "",
      conclusion: "End.",
      references: "- ref",
    });
    const headings = md.split("\n").filter((line) => line.startsWith("#"));
    assert.deepStrictEqual(headings, [
      "# Literature Review",
      "## 1. Introduction",
      "## 2. CNN methods",
      "## 3. Comparison of Reviewed Papers",
      "## 4. Research Gaps",
      "## 5. Conclusion",
      "## References",
    ]);
    assert.match(md, /## 4\. Research Gaps\n\n_Not written\._/);
  });
});

describe("quote evidence check", () => {
  const text = "Our model achieves 94.2% accuracy on the\nPlant­Village test set. Re-\nsults hold across “all” crops.";

  test("a quote found in the text (spacing, line breaks, curly quotes, hyphenation normalised) is kept", () => {
    const { kept, dropped } = verifyQuotes(["Our model achieves 94.2% accuracy on the", 'Results hold across "all" crops.'], text);
    assert.strictEqual(kept.length, 2);
    assert.strictEqual(dropped, 0);
  });

  test("a quote the model wrote or changed, or a too-short one, is dropped; at most 3 are kept", () => {
    const { kept, dropped } = verifyQuotes(["Our model achieves 99% accuracy on the", "short", "Completely invented sentence here."], text);
    assert.deepStrictEqual(kept, []);
    assert.strictEqual(dropped, 3);
    const many = verifyQuotes(Array(5).fill("Our model achieves 94.2% accuracy on the"), text);
    assert.strictEqual(many.kept.length, 3);
  });
});

describe("splitting a paper into parts", () => {
  test("parts are at most partChars long and cover all of the text", () => {
    const paragraphs = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}. ${"word ".repeat(150)}`);
    const text = paragraphs.join("\n\n");
    const parts = splitIntoParts(text, 6_000);
    assert.ok(parts.length > 1);
    for (const part of parts) assert.ok(part.length <= 6_000);
    assert.strictEqual(parts.join("").replace(/\s+/g, ""), text.replace(/\s+/g, ""), "no text lost or duplicated");
  });

  test("cuts prefer a paragraph break; text without breaks is cut hard", () => {
    const text = `${"a".repeat(4_500)}\n\n${"b".repeat(4_500)}`;
    assert.deepStrictEqual(splitIntoParts(text, 6_000), ["a".repeat(4_500), "b".repeat(4_500)]);
    assert.deepStrictEqual(splitIntoParts("c".repeat(13_000), 6_000).map((part) => part.length), [6_000, 6_000, 1_000]);
    assert.deepStrictEqual(splitIntoParts("short paper", 6_000), ["short paper"]);
  });
});

describe("model output and request schemas", () => {
  test("card: nulls become empty, extra keys are dropped, text is trimmed and capped", () => {
    const parsed = paperCardSchema.parse({ title: null, authors: ["  A. Lee ", null, ""], method: "x".repeat(5_000), extra: "ignored" });
    assert.strictEqual(parsed.title, "");
    assert.deepStrictEqual(parsed.authors, ["A. Lee"]);
    assert.ok(parsed.method.length <= 1_501);
    assert.ok(!("extra" in parsed));
    assert.throws(() => paperCardSchema.parse({ method: { nested: true } }), "a wrong type is still rejected");
  });

  test("themes: unnamed themes are dropped", () => {
    const parsed = themesSchema.parse({ themes: [{ name: "", paperIds: ["P1"] }, { name: "CNNs", paperIds: ["P1", null] }] });
    assert.deepStrictEqual(parsed.themes, [{ name: "CNNs", description: "", paperIds: ["P1"] }]);
  });

  test("request: 2..20 distinct document ids, an optional focus up to 300 characters", () => {
    const WS = "665f1c2b9d3e4a00aaaa0601";
    const a = "665f1c2b9d3e4a00cccc0001";
    const b = "665f1c2b9d3e4a00cccc0002";
    assert.ok(generateReviewSchema.safeParse({ workspaceId: WS, documentIds: [a, b] }).success);
    assert.strictEqual(generateReviewSchema.parse({ workspaceId: WS, documentIds: [a, b], focus: "  crops  " }).focus, "crops");
    for (const body of [
      { workspaceId: WS, documentIds: [a] },
      { workspaceId: WS, documentIds: [a, a.toUpperCase()] },
      { workspaceId: WS, documentIds: Array.from({ length: 21 }, (_, i) => `665f1c2b9d3e4a00cccc${String(i).padStart(4, "0")}`) },
      { workspaceId: WS, documentIds: [a, "nope"] },
      { workspaceId: WS, documentIds: [a, b], focus: "x".repeat(301) },
      { workspaceId: WS, documentIds: [a, b], focus: "line\nbreak" },
    ]) {
      assert.strictEqual(generateReviewSchema.safeParse(body).success, false, JSON.stringify(body).slice(0, 80));
    }
  });
});

describe("themes as the review uses them", () => {
  let normaliseThemes: typeof import("../services/ai-service/src/review/review.service").normaliseThemes;
  let OTHER: string;
  before(async () => {
    process.env.VOYAGE_API_KEY ||= "test-voyage-key";
    process.env.PINECONE_API_KEY ||= "test-pinecone-key";
    process.env.PINECONE_INDEX ||= "test-index";
    const mod = await import("../services/ai-service/src/review/review.service");
    normaliseThemes = mod.normaliseThemes;
    OTHER = mod.OTHER_THEME_NAME;
  });

  test("invented ids are dropped; papers left out go to an extra theme", () => {
    const out = normaliseThemes(
      [
        { name: "CNNs", description: "", paperIds: ["P1", "P9"] },
        { name: "Ghosts", description: "", paperIds: ["P8"] },
      ],
      ["P1", "P2", "P3"],
      5
    );
    assert.deepStrictEqual(out.map((t) => [t.name, t.paperIds]), [["CNNs", ["P1"]], [OTHER, ["P2", "P3"]]]);
  });

  test("at most maxThemes; with no room, left-out papers join the last theme; no usable theme: one theme of all", () => {
    const full = normaliseThemes(
      [
        { name: "A", description: "", paperIds: ["P1"] },
        { name: "B", description: "", paperIds: ["p2"] },
        { name: "C", description: "", paperIds: ["P3"] },
      ],
      ["P1", "P2", "P3", "P4"],
      2
    );
    assert.deepStrictEqual(full.map((t) => [t.name, t.paperIds]), [["A", ["P1"]], ["B", ["P2", "P3", "P4"]]]);
    const none = normaliseThemes([], ["P1", "P2"], 5);
    assert.strictEqual(none.length, 1);
    assert.deepStrictEqual(none[0].paperIds, ["P1", "P2"]);
  });
});

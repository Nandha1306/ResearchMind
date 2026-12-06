import assert from "node:assert";
import { test, describe, before } from "node:test";
import "./helpers/test-env";
import {
  applyCitations,
  arxivIdOf,
  assembleReview,
  assignLabels,
  baseLabel,
  buildComparisonTable,
  buildReferences,
  completeCard,
  fixSpacingAccents,
  surname,
  tableCell,
  verifyQuotes,
  TABLE_CELL_MAX_CHARS,
  type ReviewPaper,
} from "../services/ai-service/src/review/review-format";
import { splitIntoParts } from "../services/ai-service/src/review/paper-reader";
import { paperCardSchema, themesSchema, type PaperCard } from "../services/ai-service/src/review/review.schemas";
import { generateReviewSchema } from "../packages/validation/schemas/ai.schema";
import {
  buildCardPrompt,
  buildFramePrompt,
  buildMergePrompt,
  buildPartNotesPrompt,
  buildSectionPrompt,
} from "../services/ai-service/src/review/review.prompts";
import { PAPER_CARD_PROMPT_VERSION } from "../services/ai-service/src/review/review.config";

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

describe("completing a card from the paper's text", () => {
  // As pdf-parse extracts the first page of real arXiv papers.
  const RAG_PAGE = "Retrieval-Augmented Generation for\nKnowledge-Intensive NLP Tasks\nPatrick Lewis\nAbstract\n...\narXiv:2005.11401v4 [cs.CL] 12 Apr 2021\n";
  const DPR_PAGE = "Dense Passage Retrieval\nVladimir Karpukhin, Barlas O˘guz\narXiv:2004.04906v3  [cs.CL]  30 Sep 2020";

  test("the paper's own arXiv stamp gives its id and first-submission year; references to other papers do not", () => {
    assert.deepStrictEqual(arxivIdOf(RAG_PAGE), { id: "2005.11401", year: "2020" }, "2005 = May 2020, not the v4 date (2021)");
    assert.deepStrictEqual(arxivIdOf(DPR_PAGE), { id: "2004.04906", year: "2020" });
    assert.deepStrictEqual(arxivIdOf("arXiv:2310.11511v1 [cs.CL] 17 Oct 2023"), { id: "2310.11511", year: "2023" });
    assert.deepStrictEqual(arxivIdOf("x arXiv:1706.03762v7 [cs.LG] y"), { id: "1706.03762", year: "2017" });
    assert.deepStrictEqual(arxivIdOf("arXiv:2403.01234v2 [stat.ML] 4 Mar 2024"), { id: "2403.01234", year: "2024" }, "subject classes with a dot");
    for (const text of [
      "Language models are few-shot learners. arXiv preprint arXiv:2005.14165.", // a reference: no version, no class
      "arXiv:1611.09268 [cs], November 2016.",
      "arXiv:2013.01234v1 [cs.CL]", // month 13
      "arXiv:hep-th/9901001v1 [hep-th]", // old-style id
      "no stamp at all",
    ]) {
      assert.strictEqual(arxivIdOf(text), null, text);
    }
  });

  test("a missing year and venue come from the arXiv id; a printed year or venue is kept", () => {
    const filled = completeCard(card({ authors: ["Patrick Lewis", "Ethan Perez", "Aleksandra Piktus"] }), RAG_PAGE);
    assert.strictEqual(filled.year, "2020");
    assert.strictEqual(filled.venue, "arXiv:2005.11401");
    assert.strictEqual(baseLabel(filled, "rag.pdf"), "Lewis et al., 2020", "no more n.d.");
    const stampDate = completeCard(card({ year: "2021", venue: "" }), RAG_PAGE);
    assert.deepStrictEqual([stampDate.year, stampDate.venue], ["2020", "arXiv:2005.11401"], "the stamp's version date (2021) is replaced");
    for (const venue of ["arXiv", "Preprint / arXiv", "arXiv preprint.", "(preprint)"]) {
      const onlyArxiv = completeCard(card({ year: "2021", venue }), RAG_PAGE);
      assert.deepStrictEqual([onlyArxiv.year, onlyArxiv.venue], ["2020", "arXiv:2005.11401"], venue);
    }
    const printed = completeCard(card({ year: "NeurIPS 2020", venue: "NeurIPS" }), "arXiv:2105.11401v1 [cs.CL] 1 May 2021");
    assert.deepStrictEqual([printed.year, printed.venue], ["NeurIPS 2020", "NeurIPS"], "a real venue keeps its year");
    const venueNoYear = completeCard(card({ year: "", venue: "Findings of ACL" }), RAG_PAGE);
    assert.deepStrictEqual([venueNoYear.year, venueNoYear.venue], ["2020", "Findings of ACL"]);
    const none = completeCard(card({ year: "forthcoming" }), "no stamp");
    assert.deepStrictEqual([none.year, none.venue], ["forthcoming", ""], "nothing is invented without a stamp");
  });

  test("accents split off their letters by the PDF text are put back in names and titles", () => {
    assert.strictEqual(fixSpacingAccents("Barlas O˘guz"), "Barlas Oğuz");
    assert.strictEqual(fixSpacingAccents("Heinrich K¨uttler"), "Heinrich Küttler");
    assert.strictEqual(fixSpacingAccents("Ren´e Fran¸cois"), "René François");
    assert.strictEqual(fixSpacingAccents("Tim Rocktäschel"), "Tim Rocktäschel", "already composed: unchanged");
    assert.strictEqual(fixSpacingAccents("2 ´ 3"), "2 ´ 3", "an accent not before a letter is left alone");
    const fixed = completeCard(card({ title: "Caf´e study", authors: ["Barlas O˘guz"] }), DPR_PAGE);
    assert.deepStrictEqual([fixed.title, fixed.authors[0]], ["Café study", "Barlas Oğuz"]);
  });
});

describe("prompt rules against misread numbers and widened claims (card version 2)", () => {
  const NONCE = "n0nce";
  test("reading: numbers keep their labels, unclear table numbers are left out, training and evaluation data apart, no year from arXiv", () => {
    for (const prompt of [buildCardPrompt(NONCE, "whole"), buildCardPrompt(NONCE, "beginning"), buildPartNotesPrompt(NONCE)]) {
      assert.match(prompt, /Tables lost their layout/);
      assert.match(prompt, /otherwise leave that number out/);
      assert.match(prompt, /Trained on: \.\.\.; evaluated on: \.\.\./);
      assert.match(prompt, /Do NOT take it from an arXiv stamp/);
      assert.match(prompt, /trained, fine-tuned or kept fixed/);
    }
    const merge = buildMergePrompt(NONCE);
    assert.match(merge, /Never move a number to another model, dataset or metric/);
    assert.match(merge, /Data a paper only trains on is not an evaluation result/);
  });

  test("writing: results only on datasets the card reports, claims no wider than the card", () => {
    for (const prompt of [buildSectionPrompt(NONCE, null), buildFramePrompt(NONCE, "rag")]) {
      assert.match(prompt, /Report a result on a dataset only if that paper's card gives a result on that dataset/);
      assert.match(prompt, /Keep every claim exactly as narrow as the card states it/);
      assert.match(prompt, /never pair a number with another label/);
    }
  });

  test("stored cards of the old prompt are not reused", () => {
    assert.strictEqual(PAPER_CARD_PROMPT_VERSION, 2);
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

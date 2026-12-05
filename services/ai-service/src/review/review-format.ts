import type { PaperCard } from "./review.schemas";

/**
 * Deterministic parts of the literature review (Phase 6): everything the
 * server builds itself instead of the LLM. Pure functions; exported for tests.
 *
 *   - citation labels ("Kumar et al., 2023") from the cards;
 *   - [P#] markers written by the model -> labels; unknown ids are removed;
 *   - the comparison table and the reference list;
 *   - the check that quotes really appear in the paper's text.
 */

export type Coverage = "full" | "capped" | "partial";

export interface ReviewPaper {
  paperId: string;
  documentId: string;
  fileTitle: string;
  card: PaperCard;
  coverage: Coverage;
  label: string;
}

const MAX_LABEL_TITLE = 50;

/** "Kumar" from "R. Kumar", "Kumar, R." or "Rajesh Kumar". */
export const surname = (name: string): string => {
  const clean = name.replace(/\s+/g, " ").trim();
  if (clean.includes(",")) return clean.split(",")[0].trim();
  const words = clean.split(" ").filter(Boolean);
  return words[words.length - 1] ?? clean;
};

/** A four-digit year found in the card's year text, or null. */
export const yearOf = (card: PaperCard): string | null => card.year.match(/\b(1[89]\d{2}|20\d{2})\b/)?.[1] ?? null;

/**
 * PDF text often has an accent as a separate spacing character BEFORE its
 * letter ("O˘guz" for "Oğuz", "M¨uller" for "Müller"), as LaTeX typesets it.
 * Each such pair is turned back into one accented letter.
 */
const SPACING_ACCENTS: Record<string, string> = {
  "´": "́", // ´ acute
  "˝": "̋", // ˝ double acute
  "ˆ": "̂", // ˆ circumflex
  "˜": "̃", // ˜ tilde
  "¨": "̈", // ¨ diaeresis
  "˘": "̆", // ˘ breve
  "ˇ": "̌", // ˇ caron
  "˚": "̊", // ˚ ring
  "˙": "̇", // ˙ dot above
  "¸": "̧", // ¸ cedilla
};
const SPACING_ACCENT_BEFORE_LETTER = /([´˝ˆ˜¨˘ˇ˚˙¸])\s?(\p{L})/gu;

export const fixSpacingAccents = (text: string): string =>
  text.replace(SPACING_ACCENT_BEFORE_LETTER, (_, accent: string, letter: string) => `${letter}${SPACING_ACCENTS[accent]}`).normalize("NFC");

/**
 * The paper's own arXiv identifier, from the stamp arXiv prints on the first
 * page ("arXiv:2005.11401v4 [cs.CL] 12 Apr 2021"). References to other papers
 * ("arXiv preprint arXiv:2005.14165") have no version and subject class, so
 * they do not match. New-style identifiers only (2007 onwards).
 */
export const arxivIdOf = (text: string): { id: string; year: string } | null => {
  const match = /\barXiv:((\d{2})(\d{2})\.\d{4,5})v\d+\s*\[[a-z-]+(?:\.[A-Za-z-]+)?\]/.exec(text);
  if (!match) return null;
  const [, id, yy, mm] = match;
  const month = Number(mm);
  if (Number(yy) < 7 || month < 1 || month > 12) return null;
  return { id, year: `20${yy}` };
};

/** A venue that names no real venue: empty, or only "arXiv" / "preprint" words. */
const NO_REAL_VENUE = /^[\s./,;:()-]*((arxiv|preprint)[\s./,;:()-]*)*$/i;

/**
 * Deterministic touches to a card the model wrote, using the paper's text:
 *   - a paper with an arXiv stamp and no real venue (none, or just "arXiv" /
 *     "preprint"): the year it first appeared on arXiv, from its identifier.
 *     Models tend to copy the stamp's date instead, which is the date of the
 *     version read (RAG's v4 is dated 2021; the paper is from 2020). A year
 *     from a printed venue ("NeurIPS 2020") is kept;
 *   - such a venue becomes "arXiv:<id>";
 *   - accents of the title and author names put back on their letters.
 */
export const completeCard = (card: PaperCard, paperText: string): PaperCard => {
  const arxiv = arxivIdOf(paperText);
  const realVenue = !NO_REAL_VENUE.test(card.venue);
  return {
    ...card,
    title: fixSpacingAccents(card.title),
    authors: card.authors.map(fixSpacingAccents),
    year: arxiv && (!realVenue || yearOf(card) === null) ? arxiv.year : card.year,
    venue: arxiv && !realVenue ? `arXiv:${arxiv.id}` : card.venue,
  };
};

/** The citation label of one paper, before duplicate labels are told apart. */
export const baseLabel = (card: PaperCard, fileTitle: string): string => {
  const year = yearOf(card) ?? "n.d.";
  const authors = card.authors.map(surname).filter(Boolean);
  if (authors.length === 1) return `${authors[0]}, ${year}`;
  if (authors.length === 2) return `${authors[0]} and ${authors[1]}, ${year}`;
  if (authors.length > 2) return `${authors[0]} et al., ${year}`;
  const title = (card.title || fileTitle).replace(/\s+/g, " ").trim() || "Untitled";
  return `${title.length > MAX_LABEL_TITLE ? `${title.slice(0, MAX_LABEL_TITLE)}…` : title}, ${year}`;
};

/**
 * Labels for all papers, in order. Papers that would share a label get
 * "a", "b", ... after the year ("Kumar et al., 2023a"), as citation styles do.
 */
export const assignLabels = (papers: Array<{ card: PaperCard; fileTitle: string }>): string[] => {
  const base = papers.map((paper) => baseLabel(paper.card, paper.fileTitle));
  const counts = new Map<string, number>();
  for (const label of base) counts.set(label, (counts.get(label) ?? 0) + 1);
  const seen = new Map<string, number>();
  return base.map((label) => {
    if ((counts.get(label) ?? 0) < 2) return label;
    const index = seen.get(label) ?? 0;
    seen.set(label, index + 1);
    return `${label}${String.fromCharCode(97 + (index % 26))}`;
  });
};

/** A bracket of paper ids: [P1], [P1, P3], [P2; P4] (case and spacing tolerated). */
const CITATION = /\s?\[\s*(P\d{1,3}(?:\s*[,;]\s*P\d{1,3})*)\s*\]/gi;

export interface CitationResult {
  text: string;
  /** Paper ids cited that exist in the review. */
  cited: string[];
  /** Ids the model cited that are not in the review (removed from the text). */
  removed: string[];
}

/**
 * Replace the model's [P#] markers by labels. Known ids become
 * "[Kumar et al., 2023; Lee, 2021]"; unknown ids are dropped, and a bracket
 * with no known id is removed entirely.
 */
export const applyCitations = (text: string, labels: Map<string, string>): CitationResult => {
  const cited = new Set<string>();
  const removed = new Set<string>();
  const out = text.replace(CITATION, (match, group: string) => {
    const ids = group.split(/[,;]/).map((id) => id.trim().toUpperCase());
    const known = [...new Set(ids)].filter((id) => {
      if (labels.has(id)) return true;
      removed.add(id);
      return false;
    });
    if (known.length === 0) return "";
    known.forEach((id) => cited.add(id));
    const leading = match.startsWith(" ") || match.startsWith("\t") || match.startsWith("\n") ? match[0] : "";
    return `${leading}[${known.map((id) => escapeInline(labels.get(id) ?? id)).join("; ")}]`;
  });
  return { text: out, cited: [...cited], removed: [...removed] };
};

/** Characters that would start Markdown structure inside a table cell or reference. */
export const escapeInline = (value: string) => value.replace(/\\/g, "\\\\").replace(/([*_`[\]<>|])/g, "\\$1");

export const TABLE_CELL_MAX_CHARS = 160;

/** One table cell: one line, escaped, shortened; "Not stated" when empty. */
export const tableCell = (value: string): string => {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return "Not stated";
  const short = text.length > TABLE_CELL_MAX_CHARS ? `${text.slice(0, TABLE_CELL_MAX_CHARS).trimEnd()}…` : text;
  return escapeInline(short);
};

const COVERAGE_MARK: Record<Coverage, string> = { full: "", capped: " ‡", partial: " †" };

/** The comparison table, one row per paper, in paper order. */
export const buildComparisonTable = (papers: ReviewPaper[]): string => {
  const rows = papers.map((paper) =>
    [
      `${escapeInline(paper.label)}${COVERAGE_MARK[paper.coverage]}`,
      tableCell(paper.card.method),
      tableCell(paper.card.dataset),
      tableCell(paper.card.results),
      tableCell(paper.card.limitations),
    ].join(" | ")
  );
  const lines = [
    "| Paper | Method | Dataset | Key results | Limitations |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map((row) => `| ${row} |`),
  ];
  const notes: string[] = [];
  if (papers.some((paper) => paper.coverage === "partial")) {
    notes.push("† Only the beginning of this paper could be read; details from later sections may be missing.");
  }
  if (papers.some((paper) => paper.coverage === "capped")) {
    notes.push("‡ This paper is very long; only its first part (up to the reading limit) was read.");
  }
  return notes.length ? `${lines.join("\n")}\n\n${notes.map((note) => `*${note}*`).join("  \n")}` : lines.join("\n");
};

/** The reference list, sorted by label. Built from the cards, never by the model. */
export const buildReferences = (papers: ReviewPaper[]): string =>
  [...papers]
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((paper) => {
      const { card } = paper;
      const authors = card.authors.length ? escapeInline(card.authors.slice(0, 10).join(", ") + (card.authors.length > 10 ? ", et al." : "")) : null;
      const year = yearOf(card) ?? "n.d.";
      const title = escapeInline((card.title || paper.fileTitle).replace(/\s+/g, " ").trim());
      const venue = card.venue ? ` ${escapeInline(card.venue)}.` : "";
      const source = card.title ? "" : " (title taken from the file name)";
      return `- **[${escapeInline(paper.label)}]** ${authors ? `${authors} ` : ""}(${year}). *${title}*.${venue}${source}`;
    })
    .join("\n");

/** Lower-case, one space, plain quotes and dashes, no hyphenation at line ends. */
export const normaliseForMatch = (value: string) =>
  value
    .replace(/(\w)-\s*\n\s*(\w)/g, "$1$2")
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Shortest quote worth checking. */
export const MIN_QUOTE_CHARS = 20;

/**
 * Keep only quotes that really appear in the paper's text (after
 * normalising spacing, quotes, dashes and line-end hyphenation). Quotes the
 * model wrote itself, or changed, are dropped.
 */
export const verifyQuotes = (quotes: string[], paperText: string, max = 3): { kept: string[]; dropped: number } => {
  const haystack = normaliseForMatch(paperText);
  const kept: string[] = [];
  let dropped = 0;
  for (const quote of quotes) {
    const needle = normaliseForMatch(quote).replace(/^["']|["']$/g, "");
    if (needle.length >= MIN_QUOTE_CHARS && haystack.includes(needle) && kept.length < max) kept.push(quote);
    else dropped++;
  }
  return { kept, dropped };
};

export interface ReviewSection {
  key: string;
  title: string;
  body: string;
}

/** The finished review in Markdown. Section numbers are added here. */
export const assembleReview = ({
  title,
  introduction,
  sections,
  table,
  researchGaps,
  conclusion,
  references,
}: {
  title: string;
  introduction: string;
  sections: ReviewSection[];
  table: string;
  researchGaps: string;
  conclusion: string;
  references: string;
}): string => {
  const parts = [`# ${title}`];
  let n = 1;
  const add = (heading: string, body: string) => {
    parts.push(`## ${n}. ${heading}\n\n${body.trim() || "_Not written._"}`);
    n++;
  };
  add("Introduction", introduction);
  for (const section of sections) add(escapeInline(section.title), section.body);
  add("Comparison of Reviewed Papers", table);
  add("Research Gaps", researchGaps);
  add("Conclusion", conclusion);
  parts.push(`## References\n\n${references}`);
  return `${parts.join("\n\n")}\n`;
};

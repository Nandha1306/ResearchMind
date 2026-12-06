/*
 * Citation markers in AI answers. The server stores `[Source N]` (ai-service
 * citation-validator.service.ts normalizeSourceMarkers); the same rewrite runs
 * here for text the server has not normalised: tokens while an answer
 * streams, and answers stored before the rule existed. Keep the two in step.
 */

/** `【Source 3】`, `［Source 3］`, `【Source 3†L1-L4】`, `【source-<nonce> id="3"]`, ... */
const LOOSE_SOURCE_MARKER =
  /[[【［]\s*(?:source\s*(\d{1,3})|source-[0-9a-f]+\s+id\s*=\s*"?(\d{1,3})"?)[^\]】］\n]{0,40}?[\]】］]/gi;

/** Every loose citation marker as `[Source N]`. */
export const normalizeSourceMarkers = (text: string): string =>
  text.replace(LOOSE_SOURCE_MARKER, (_, plain: string | undefined, tagged: string | undefined) => `[Source ${plain ?? tagged}]`);

const TABLE_SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim())
    .filter(Boolean);

const endSentence = (text: string) => {
  const trimmed = text.trim();
  return /[.!?:]$/.test(trimmed.replace(/(\s*\[Source \d+\])+$/, "")) ? trimmed : `${trimmed}.`;
};

/** Tables as sentences ("Goal: To overcome…."), header rows dropped; headings end with a full stop. */
const flattenBlocks = (markdown: string): string => {
  const lines = markdown.replace(/```[\s\S]*?```/g, " ").split("\n");
  return lines
    .map((line, index) => {
      if (TABLE_SEPARATOR.test(line)) return "";
      if (isTableRow(line)) {
        if (TABLE_SEPARATOR.test(lines[index + 1] ?? "")) return ""; // the header row
        const [first, ...rest] = cellsOf(line);
        return rest.length ? endSentence(`${first}: ${rest.join("; ")}`) : (first ?? "");
      }
      const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
      if (heading) return endSentence(heading[1]);
      return line;
    })
    .join("\n");
};

/**
 * A short plain-text preview of a Markdown answer (dashboard cards, lists):
 * no headings, emphasis, tables, HTML, links or citation markers, one line,
 * cut at a word boundary to at most `maxChars` characters.
 */
export const answerPreview = (markdown: string, maxChars = 280): string => {
  const text = flattenBlocks(normalizeSourceMarkers(markdown))
    .replace(/<br\s*\/?>/gi, "; ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\[Source \d+\]/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // links and images: their text
    .replace(/^\s{0,3}#{1,6}\s+/gm, "") // headings
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "") // list markers
    .replace(/(\*\*|__|\*|_|`|~~)/g, "")
    .replace(/\$\$?([^$]*)\$\$?/g, "$1")
    .replace(/(?:\s*·\s*){2,}/g, " · ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1") // "errors [Source 2]." → "errors."
    .replace(/([.,;:!?]);/g, "$1") // "retrieval.<br>Adapt" → "retrieval. Adapt"
    .replace(/^\s*·\s*|\s*·\s*$/g, "")
    .trim();
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s·;,:.-]+$/, "")}…`;
};

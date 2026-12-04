import { z } from "zod";

/*
 * Model output of the literature review passes (Phase 6). LLMs routinely emit
 * `null` for unknown fields, omit empty lists or add extra keys: those are
 * normalised (null -> "" / [], extra keys dropped, text trimmed and capped)
 * instead of failing the pass. Wrong TYPES are still rejected.
 */

const cappedText = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => {
      const text = (value ?? "").replace(/\s+/g, " ").trim();
      return text.length > max ? `${text.slice(0, max)}…` : text;
    });

const cappedList = (maxItems: number, maxChars: number) =>
  z
    .array(z.string().nullish())
    .nullish()
    .transform((list) =>
      (list ?? [])
        .map((item) => (item ?? "").replace(/\s+/g, " ").trim())
        .filter((item) => item.length > 0)
        .slice(0, maxItems)
        .map((item) => (item.length > maxChars ? item.slice(0, maxChars) : item))
    );

/** Longest text of one card field (method, results, ...). */
export const CARD_FIELD_MAX_CHARS = 1_500;
/** Longest quote kept from a paper. */
export const CARD_QUOTE_MAX_CHARS = 400;

/**
 * A paper card: what the review needs to know about one paper. The same
 * shape is used for the notes of one part of a paper and for the merged
 * card; an empty string means "not found in the text read".
 */
export const paperCardSchema = z.object({
  title: cappedText(300),
  authors: cappedList(30, 120),
  year: cappedText(20),
  venue: cappedText(200),
  problem: cappedText(CARD_FIELD_MAX_CHARS),
  method: cappedText(CARD_FIELD_MAX_CHARS),
  dataset: cappedText(CARD_FIELD_MAX_CHARS),
  results: cappedText(CARD_FIELD_MAX_CHARS),
  advantages: cappedText(CARD_FIELD_MAX_CHARS),
  limitations: cappedText(CARD_FIELD_MAX_CHARS),
  quotes: cappedList(6, CARD_QUOTE_MAX_CHARS),
});

export type PaperCard = z.infer<typeof paperCardSchema>;

/** Themes the papers are grouped into (pass 2). Paper ids are checked by the service. */
export const themesSchema = z.object({
  themes: z
    .array(
      z.object({
        name: cappedText(120),
        description: cappedText(400),
        paperIds: cappedList(50, 10),
      })
    )
    .nullish()
    .transform((list) => (list ?? []).filter((theme) => theme.name.length > 0)),
});

export type ThemesOutput = z.infer<typeof themesSchema>;

const frameText = z
  .string()
  .nullish()
  .transform((value) => (value ?? "").trim().slice(0, 12_000));

/** Introduction, research gaps and conclusion (pass 4); Markdown, citing [P#]. */
export const frameSchema = z.object({
  introduction: frameText,
  researchGaps: frameText,
  conclusion: frameText,
});

export type FrameOutput = z.infer<typeof frameSchema>;

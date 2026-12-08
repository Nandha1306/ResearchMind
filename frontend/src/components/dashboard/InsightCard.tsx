import React from "react";
import type { InsightCardProps } from "../../types/dashboard.types";

/*
 * The latest answer, on a sheet: the question in condensed ink, the answer in
 * reading type, and a foot with how many sources it used (yellow: evidence).
 */
export const InsightCard: React.FC<InsightCardProps> = ({
  title,
  description,
  timestamp,
  metricValue,
  metricLabel,
  ctaText = "Explore with AI",
  onCtaClick,
}) => {
  return (
    <article className="sheet p-6 sm:p-8 min-w-0">
      <p className="text-[13.5px] text-text-muted">
        <span>Latest answer</span>
        <span aria-hidden="true"> · </span>
        <span>{timestamp}</span>
      </p>

      <h2
        className="font-display text-[clamp(28px,3.2vw,40px)] leading-[1] text-text-primary mt-3 line-clamp-3 break-words"
        title={title}
      >
        {title}
      </h2>
      <p className="font-read text-[16.5px] leading-[1.7] text-text-primary mt-5 line-clamp-4 break-words">{description}</p>

      <div className="mt-6 pt-4 border-t border-dashed border-border-strong flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex items-center gap-2 text-[13.5px] text-text-secondary">
          <span className="tag tag-yellow tabular-nums">{metricValue}</span>
          <span>{metricLabel}</span>
        </span>
        {onCtaClick && (
          <button type="button" onClick={onCtaClick} className="link-ink text-[13.5px] ml-auto">
            {ctaText}
          </button>
        )}
      </div>
    </article>
  );
};

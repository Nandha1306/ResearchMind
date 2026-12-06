import React from "react";
import { Sparkles, ArrowRight } from "lucide-react";
import type { InsightCardProps } from "../../types/dashboard.types";
import { Button } from "../ui/button";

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
    <div className="@container relative overflow-hidden bg-bg-surface border border-border-default hover:border-accent-primary/30 rounded-xl p-5 sm:p-6 transition-all duration-200">
      {/* Decorative top border highlight */}
      <div className="absolute top-0 left-0 right-0 h-[3px] bg-accent-primary" />

      <div className="flex flex-col @xl:flex-row @xl:items-center gap-5 @xl:gap-6">
        {/* Left main content */}
        <div className="flex-1 min-w-0 flex flex-col gap-3">
          <div className="flex items-center gap-2 text-accent-primary min-w-0">
            <Sparkles className="w-4 h-4 fill-accent-primary shrink-0" aria-hidden="true" />
            <span className="text-[11px] font-bold uppercase tracking-widest truncate">ResearchMind Insight</span>
            <span className="text-text-muted text-[11px] font-normal shrink-0">• {timestamp}</span>
          </div>

          <h2 className="text-lg md:text-xl font-bold text-text-primary leading-snug line-clamp-2 break-words" title={title}>
            {title}
          </h2>
          <p className="text-[13px] text-text-secondary leading-relaxed line-clamp-4 break-words">{description}</p>

          <div className="pt-1 mt-auto">
            <Button
              onClick={onCtaClick}
              className="bg-accent-primary hover:bg-accent-hover text-white text-[13px] font-medium px-4 py-2 h-9 rounded-lg gap-2 cursor-pointer inline-flex items-center shadow-sm transition-all duration-150"
            >
              <span>{ctaText}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </Button>
          </div>
        </div>

        {/* Right metric */}
        <div className="flex @xl:flex-col items-center @xl:justify-center gap-3 @xl:gap-1.5 shrink-0 @xl:w-36 px-4 py-3 @xl:py-6 bg-bg-elevated border border-border-subtle rounded-xl text-center">
          <span className="text-3xl @xl:text-4xl font-extrabold text-accent-primary leading-none tabular-nums">{metricValue}</span>
          <span className="text-[11px] uppercase tracking-wider text-text-muted font-bold">{metricLabel}</span>
        </div>
      </div>
    </div>
  );
};

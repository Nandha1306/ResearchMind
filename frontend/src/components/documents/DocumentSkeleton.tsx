import React from "react";

interface DocumentSkeletonProps {
  count?: number;
}

/** Placeholder rows while the library loads. */
export const DocumentSkeleton: React.FC<DocumentSkeletonProps> = ({ count = 6 }) => {
  return (
    <div aria-hidden="true" className="animate-pulse">
      <div className="pb-2 border-b-[1.5px] border-border-strong">
        <div className="h-3 w-24 rounded-[3px] bg-text-primary/[0.08]" />
      </div>
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="flex items-center gap-4 px-2.5 py-3 border-b border-border-default">
          <div className="w-[30px] h-[38px] rounded-[2px] bg-text-primary/[0.08] shrink-0" />
          <div className="flex-1 space-y-2">
            <div className="h-4 rounded-[3px] bg-text-primary/[0.08] w-3/5" />
            <div className="h-3 rounded-[3px] bg-text-primary/[0.06] w-1/4" />
          </div>
          <div className="w-16 h-[18px] rounded-[4px] bg-text-primary/[0.08]" />
          <div className="hidden md:block w-20 h-3 rounded-[3px] bg-text-primary/[0.06]" />
          <div className="hidden md:block w-16 h-3 rounded-[3px] bg-text-primary/[0.06]" />
        </div>
      ))}
    </div>
  );
};

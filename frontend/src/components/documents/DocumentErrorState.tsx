import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface DocumentErrorStateProps {
  message?: string;
  onRetry: () => void;
}

export const DocumentErrorState: React.FC<DocumentErrorStateProps> = ({
  message = "Something went wrong while fetching your workspace documents.",
  onRetry,
}) => {
  return (
    <div role="alert" className="sheet p-8 my-6 text-center space-y-4 max-w-lg mx-auto">
      <AlertTriangle className="w-7 h-7 text-error mx-auto" aria-hidden="true" />

      <div className="space-y-1.5">
        <h3 className="section-title">Unable to load documents</h3>
        <p className="text-[13.5px] text-text-secondary leading-relaxed">{message}</p>
      </div>

      <button type="button" onClick={onRetry} className="btn-ink">
        <RefreshCw className="w-4 h-4" />
        <span>Try again</span>
      </button>
    </div>
  );
};

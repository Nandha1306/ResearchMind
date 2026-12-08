import React from "react";
import type { EmbeddingStatus } from "../../types/document.types";
import { Loader2 } from "lucide-react";

interface DocumentStatusBadgeProps {
  status: EmbeddingStatus;
}

/**
 * The processing status as a highlighter tag, by meaning (docs/design/notebook-ui.md):
 * waiting or being read = blue, indexed and searchable = green, failed = red outline.
 */
export const DocumentStatusBadge: React.FC<DocumentStatusBadgeProps> = ({ status }) => {
  switch (status) {
    case "indexing":
      return (
        <span className="tag tag-blue select-none">
          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
          <span>Indexing</span>
        </span>
      );
    case "indexed":
      return <span className="tag tag-green select-none">Indexed</span>;
    case "failed":
      return <span className="tag tag-red select-none">Failed</span>;
    case "pending":
    default:
      return <span className="tag tag-blue select-none">Pending</span>;
  }
};

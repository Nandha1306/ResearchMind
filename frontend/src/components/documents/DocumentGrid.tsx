import React from "react";
import type { DocumentItem } from "../../types/document.types";
import { DocumentCard, DocumentListHeader } from "./DocumentCard";

interface DocumentGridProps {
  documents: DocumentItem[];
  onSelectDocument?: (document: DocumentItem) => void;
  onDeleteDocument?: (document: DocumentItem) => void;
  onReindexDocument?: (document: DocumentItem) => void;
  /** Ids of documents with a delete/re-index request in progress. */
  busyDocumentIds?: string[];
}

/** The library: rows on paper separated by hairlines, under an ink rule. */
export const DocumentGrid: React.FC<DocumentGridProps> = ({
  documents,
  onSelectDocument,
  onDeleteDocument,
  onReindexDocument,
  busyDocumentIds = [],
}) => {
  return (
    <div>
      <DocumentListHeader />
      {documents.map((doc) => (
        <DocumentCard
          key={doc._id}
          document={doc}
          onSelect={onSelectDocument}
          onDelete={onDeleteDocument}
          onReindex={onReindexDocument}
          isBusy={busyDocumentIds.includes(doc._id)}
        />
      ))}
    </div>
  );
};

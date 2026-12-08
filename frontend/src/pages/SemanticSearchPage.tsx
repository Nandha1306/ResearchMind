import React, { Suspense, lazy, useState, useMemo, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { Options as MarkdownOptions } from "react-markdown";
import { readInitialQuery } from "../utils/navigation";
import { useWorkspaceStore } from "../store/workspace.store";
import { useWorkspaceDocuments } from "../hooks/useDocuments";
import { useAiQuery } from "../hooks/useAiQuery";
import type { DocumentItem } from "../types/document.types";
import { downloadDocumentFile } from "../utils/document-file";
import { documentApi } from "../api/document.api";
import type { AISource } from "../utils/sse";
import { Send, Square, RotateCcw, AlertCircle, Loader2, ExternalLink } from "lucide-react";
import { MathMarkdown } from "../components/ui/MathMarkdown";
import { answerPreview, normalizeSourceMarkers } from "../utils/citations";

// ARC-011: react-pdf and pdf.js load only when a PDF is opened.
const PdfViewerModal = lazy(() =>
  import("../components/documents/PdfViewerModal").then((m) => ({ default: m.PdfViewerModal }))
);
// Phase 5: a cited note opens in the note viewer (it has no file to download).
const NoteViewerModal = lazy(() =>
  import("../components/documents/NoteViewerModal").then((m) => ({ default: m.NoteViewerModal }))
);

interface MdNode {
  type: string;
  value?: string;
  data?: Record<string, unknown>;
  children?: MdNode[];
}

const CITATION = /\[Source (\d{1,3})\]/g;
/** Where a cited clause starts: after a sentence or clause mark. */
const CLAUSE_BOUNDARY = /[.!?;:,()]\s+/g;
const MAX_HIGHLIGHT = 90;

/**
 * remark plugin: each `[Source N]` in an answer becomes a small ink citation
 * chip (`cite`), and the short clause it supports gets the yellow highlighter
 * (evidence). Only spans are made, never HTML or links, so the hardened
 * options of markdown-options.ts still apply. A number that was not part of
 * the retrieved context is drawn as a red outline instead.
 */
const remarkCitations =
  ({ unverified }: { unverified: number[] }) =>
  (tree: MdNode) => {
    const chip = (n: number): MdNode => ({
      type: "citation",
      data: {
        hName: "span",
        hProperties: {
          className: unverified.includes(n)
            ? ["cite", "bg-transparent!", "text-error!", "ring-1", "ring-error"]
            : ["cite"],
          title: unverified.includes(n) ? `Source ${n} (not in the retrieved context)` : `Source ${n}`,
        },
      },
      children: [
        { type: "citationLabel", data: { hName: "span", hProperties: { className: ["sr-only"] } }, children: [{ type: "text", value: "Source " }] },
        { type: "text", value: String(n) },
      ],
    });
    const highlight = (text: string): MdNode => ({
      type: "citedClause",
      data: { hName: "span", hProperties: { className: ["hl"] } },
      children: [{ type: "text", value: text }],
    });

    const split = (value: string, startsBlock: boolean): MdNode[] => {
      const out: MdNode[] = [];
      let last = 0;
      for (const match of value.matchAll(CITATION)) {
        const index = match.index ?? 0;
        const before = value.slice(last, index);
        // The clause this marker closes: from the last clause mark (or the start of the paragraph).
        let clauseStart = -1;
        for (const boundary of before.matchAll(CLAUSE_BOUNDARY)) clauseStart = (boundary.index ?? 0) + boundary[0].length;
        if (clauseStart < 0 && (last > 0 || startsBlock)) clauseStart = before.length - before.trimStart().length;
        const clause = clauseStart >= 0 ? before.slice(clauseStart).trimEnd() : "";
        if (clause.length >= 3 && clause.length <= MAX_HIGHLIGHT && /\p{L}/u.test(clause)) {
          if (clauseStart > 0) out.push({ type: "text", value: before.slice(0, clauseStart) });
          out.push(highlight(clause));
        } else {
          // The chip sits against the word it follows.
          const kept = before.replace(/\s+$/, "");
          if (kept) out.push({ type: "text", value: kept });
        }
        out.push(chip(Number(match[1])));
        last = index + match[0].length;
      }
      if (last === 0) return [{ type: "text", value }];
      if (last < value.length) out.push({ type: "text", value: value.slice(last) });
      return out;
    };

    const walk = (node: MdNode) => {
      if (!node.children) return;
      node.children = node.children.flatMap((child, index): MdNode[] => {
        if (child.type !== "text" || !child.value || !child.value.includes("[Source ")) {
          walk(child);
          return [child];
        }
        return split(child.value, index === 0);
      });
    };
    walk(tree);
  };

const FILTERS: Array<{ id: "all" | "pdf" | "docx"; label: string }> = [
  { id: "all", label: "All" },
  { id: "pdf", label: "PDF" },
  { id: "docx", label: "DOCX" },
];

export const SemanticSearchPage: React.FC = () => {
  const { currentWorkspace } = useWorkspaceStore();
  const workspaceId = currentWorkspace?._id;

  // Fetch workspace documents for documentId -> filename/URL resolution
  const { data: documents = [] } = useWorkspaceDocuments(workspaceId);

  // Map documentId to DocumentItem metadata for instant lookup
  const docMap = useMemo(() => {
    const map = new Map<string, DocumentItem>();
    for (const doc of documents) {
      map.set(doc._id, doc);
    }
    return map;
  }, [documents]);

  // AI Q&A Streaming Hook
  const {
    query: activeQuery,
    answer,
    sources,
    sessionId,
    isStreaming,
    error,
    answerIsPartial,
    unverifiedCitations,
    history,
    historyLoading,
    submitQuery,
    cancelStream,
    loadHistoryItem,
    clearCurrent,
  } = useAiQuery({ workspaceId });

  // Local Form Input & Filters State
  const [inputQuery, setInputQuery] = useState("");

  /*
   * A question handed over by the right-panel "Ask ResearchMind" box or the
   * top-bar search arrives as router state (P1-A19). Submit it once per
   * navigation, then drop it from the history entry so a refresh or Back does
   * not ask it again.
   */
  const location = useLocation();
  const navigate = useNavigate();
  const consumedNavigationKey = useRef<string | null>(null);
  useEffect(() => {
    const initialQuery = readInitialQuery(location.state);
    if (!initialQuery || !workspaceId || consumedNavigationKey.current === location.key) return;
    consumedNavigationKey.current = location.key;
    navigate(location.pathname, { replace: true, state: null });
    setInputQuery(initialQuery);
    submitQuery(initialQuery);
  }, [location, workspaceId, submitQuery, navigate]);
  const [activeFilter, setActiveFilter] = useState<"all" | "pdf" | "docx">("all");
  const [selectedPdf, setSelectedPdf] = useState<DocumentItem | null>(null);
  const [selectedNote, setSelectedNote] = useState<DocumentItem | null>(null);

  // Citation chips and highlighted cited clauses in the answer.
  const citationPlugins = useMemo<MarkdownOptions["remarkPlugins"]>(
    () => [[remarkCitations, { unverified: unverifiedCitations }]],
    [unverifiedCitations]
  );

  // Filter sources based on selected fileType filter; keep each source's number ([Source N]).
  const filteredSources = useMemo(() => {
    const numbered = sources.map((source, index) => ({ source, number: index + 1 }));
    if (activeFilter === "all") return numbered;
    return numbered.filter(({ source }) => source.fileType === activeFilter);
  }, [sources, activeFilter]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isStreaming) return;
    const trimmed = inputQuery.trim();
    if (!trimmed || trimmed.length > 1000) return;
    submitQuery(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  const handleOpenSourceDoc = (source: AISource) => {
    const doc = docMap.get(source.documentId);
    if (doc) {
      if (doc.fileType === "pdf") {
        setSelectedPdf(doc);
      } else if (doc.fileType === "note") {
        setSelectedNote(doc);
      } else {
        // Private file (SEC-005): fetched through the authenticated API and saved.
        void downloadDocumentFile(documentApi.getDocumentFile, doc._id, doc.originalName).catch(() => {
          window.alert(`Could not download "${doc.originalName}". Please try again.`);
        });
      }
    }
  };

  const workspaceName = currentWorkspace?.name || "this workspace";
  const showAnswer = isStreaming || Boolean(answer);

  const composer = (
    <form onSubmit={handleSubmit} className={showAnswer ? "mt-10" : ""}>
      <div className="flex items-end gap-2.5 bg-bg-surface border border-border-strong focus-within:border-text-primary rounded-[10px] pl-4 pr-2.5 py-2.5 shadow-sheet transition-colors">
        <label htmlFor="ask-question" className="sr-only">
          Your question
        </label>
        <textarea
          id="ask-question"
          value={inputQuery}
          onChange={(e) => setInputQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={showAnswer ? "Ask a follow-up, or a new question" : "Ask a question about your workspace documents (e.g. 'Which exercise demonstrates encapsulation?')"}
          rows={showAnswer ? 1 : 3}
          disabled={isStreaming}
          maxLength={1000}
          className="flex-1 min-h-[26px] max-h-40 py-1.5 bg-transparent text-text-primary text-[15px] leading-normal placeholder:text-text-muted outline-none resize-none no-scrollbar"
        />
        {isStreaming ? (
          <button type="button" onClick={cancelStream} className="btn-danger btn-sm">
            <Square className="w-3 h-3 fill-current" aria-hidden="true" />
            Stop generating
          </button>
        ) : (
          <button
            type="submit"
            disabled={!inputQuery.trim() || inputQuery.trim().length > 1000}
            className="btn-ink btn-sm"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            Ask AI
          </button>
        )}
      </div>
      <p className="mt-2 text-[12px] text-text-muted">
        Answers use only documents in {workspaceName}. Press Enter to ask, Shift+Enter for a new line ·{" "}
        <span className="tabular-nums">{inputQuery.length}/1000</span>
      </p>
    </form>
  );

  return (
    <div className="px-6 md:px-9 pt-10 pb-20 max-w-[1320px] w-full">
      <header className="flex items-end justify-between gap-6 flex-wrap mb-9">
        <div>
          <h1 className="page-title">AI researcher</h1>
          <p className="page-lede mt-3">
            Ask a grounded question about the documents in {workspaceName}. Every answer cites the passages it comes
            from.
          </p>
        </div>
        {(activeQuery || answer || error) && (
          <button type="button" onClick={clearCurrent} className="btn-ink">
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
            New search
          </button>
        )}
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)] gap-9 items-start">
        {/* Your questions (private to you, SEC-023) */}
        <aside aria-labelledby="ask-history-heading" className="lg:sticky lg:top-20 order-2 lg:order-1">
          <h2 id="ask-history-heading" className="text-[12px] font-medium text-text-muted px-2 pb-2">
            Your questions
          </h2>
          {historyLoading ? (
            <p className="flex items-center gap-2 px-2 py-3 text-[12px] text-text-muted">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              Loading history...
            </p>
          ) : history.length === 0 ? (
            <div className="px-2 py-2 space-y-1">
              {/* SEC-023: history is private to the asking user. */}
              <p className="text-[13.5px] text-text-secondary">You have no previous Q&A sessions in this workspace.</p>
              <p className="text-[12px] text-text-muted">Ask a question to start logging sessions.</p>
            </div>
          ) : (
            <ul className="grid gap-0.5 max-h-[calc(100vh-14rem)] overflow-y-auto no-scrollbar">
              {history.map((item) => {
                const current = sessionId === item._id;
                return (
                  <li key={item._id}>
                    <button
                      type="button"
                      onClick={() => loadHistoryItem(item)}
                      aria-current={current ? "true" : undefined}
                      className={`w-full text-left p-2 rounded-[5px] transition-colors cursor-pointer ${
                        current
                          ? "bg-bg-surface shadow-sheet text-text-primary"
                          : "text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.05]"
                      }`}
                    >
                      <span className={`text-[13.5px] leading-snug line-clamp-2 ${current ? "font-semibold" : "font-medium"}`}>
                        {item.query}
                      </span>
                      <span className="mt-1 text-[12px] leading-snug text-text-muted line-clamp-2">
                        {answerPreview(item.answer, 160)}
                      </span>
                      <span className="block mt-1 text-[12px] text-text-muted">
                        {new Date(item.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })} ·{" "}
                        {item.sources?.length || 0} source{item.sources?.length === 1 ? "" : "s"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <div className="min-w-0 order-1 lg:order-2">
          {!showAnswer && composer}

          {error && (
            <div role="alert" className={`${showAnswer ? "mb-6" : "mt-6"} p-4 rounded-[3px] bg-error/10 border-l-[3px] border-error flex items-start gap-3`}>
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-error" aria-hidden="true" />
              <div className="space-y-1 text-[13.5px]">
                <h4 className="font-semibold text-text-primary">Generation error</h4>
                <p className="text-text-secondary leading-relaxed">{error}</p>
                <button
                  type="button"
                  onClick={() => activeQuery && submitQuery(activeQuery)}
                  className="link-ink text-[13.5px] mt-1"
                >
                  Try request again
                </button>
              </div>
            </div>
          )}

          {showAnswer && (
            <article aria-labelledby="ask-question-heading" aria-busy={isStreaming}>
              <h2
                id="ask-question-heading"
                className="font-display text-[clamp(28px,3vw,40px)] leading-[1.02] text-text-primary max-w-[24ch] break-words"
              >
                {activeQuery}
              </h2>
              <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px] text-text-muted">
                {error ? (
                  <span className="tag tag-red">
                    {answerIsPartial ? "Incomplete response — generation failed" : "Response unavailable"}
                  </span>
                ) : isStreaming ? (
                  <span className="tag tag-blue">
                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                    Streaming response...
                  </span>
                ) : (
                  <span>
                    AI grounded response · answered from {sources.length} source{sources.length === 1 ? "" : "s"} in your
                    workspace
                  </span>
                )}
                {sessionId && <span className="text-[12px] tabular-nums">Session {sessionId.slice(-8)}</span>}
              </p>

              <div className="mt-6 max-w-[68ch] min-h-[60px] text-text-primary">
                {/* ARC-002: Markdown + KaTeX with the hardened options; [Source N] become citation chips. */}
                {answer && <MathMarkdown content={normalizeSourceMarkers(answer)} className="prose-read" extraRemarkPlugins={citationPlugins} />}
                {isStreaming && (
                  <span className="inline-block w-2 h-[1.05em] ml-0.5 align-[-0.15em] bg-text-primary animate-pulse" aria-hidden="true" />
                )}
                {!answer && isStreaming && (
                  <span className="font-read italic text-text-muted">Reading the workspace documents and writing an answer...</span>
                )}
              </div>

              {unverifiedCitations.length > 0 && (
                <div className="mt-6 max-w-[68ch] p-3.5 rounded-[3px] bg-error/10 border-l-[3px] border-error flex items-start gap-2.5 text-[13.5px]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-error" aria-hidden="true" />
                  <p className="text-text-secondary leading-relaxed">
                    This answer referenced{" "}
                    {unverifiedCitations.map((n) => `[Source ${n}]`).join(", ")}, which
                    {unverifiedCitations.length === 1 ? " was" : " were"} not part of the
                    retrieved context. Treat{" "}
                    {unverifiedCitations.length === 1 ? "that citation" : "those citations"} as
                    unverified.
                  </p>
                </div>
              )}

              {sources.length > 0 && (
                <section aria-labelledby="ask-sources-heading" className="mt-9">
                  <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
                    <h3 id="ask-sources-heading" className="text-[13.5px] font-semibold text-text-primary">
                      Sources used ({filteredSources.length})
                    </h3>
                    <div className="flex items-center gap-1" role="group" aria-label="Source filter">
                      {FILTERS.map(({ id, label }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setActiveFilter(id)}
                          aria-pressed={activeFilter === id}
                          className={`h-7 px-2.5 rounded-lg text-[12px] font-semibold transition-colors cursor-pointer ${
                            activeFilter === id
                              ? "bg-accent-primary text-on-accent"
                              : "text-text-secondary hover:text-text-primary hover:bg-text-primary/[0.06]"
                          }`}
                        >
                          {id === "all" ? `${label} (${sources.length})` : label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {filteredSources.map(({ source, number }) => {
                      const doc = docMap.get(source.documentId);
                      const fileName = doc?.originalName || `Document ${source.documentId.slice(-6)}`;
                      const scorePercent = (source.score * 100).toFixed(1);
                      return (
                        <li key={`${source.documentId}-${source.chunkIndex}-${number}`}>
                          <button
                            type="button"
                            onClick={() => handleOpenSourceDoc(source)}
                            className="sheet w-full h-full text-left px-4 py-3.5 transition-colors hover:border-text-primary cursor-pointer group"
                          >
                            <span className="flex items-baseline gap-2.5">
                              <span className="shrink-0 text-[12px] font-extrabold leading-[1.4] px-[5px] rounded-[3px] bg-text-primary text-hl-yellow dark:bg-hl-yellow dark:text-on-hl tabular-nums">
                                {number}
                              </span>
                              <span className="min-w-0 flex-1 text-[13.5px] font-semibold text-text-primary leading-snug break-words">
                                {fileName}
                              </span>
                              <ExternalLink
                                className="w-3.5 h-3.5 text-text-muted shrink-0 self-center opacity-0 group-hover:opacity-100 transition-opacity"
                                aria-hidden="true"
                              />
                            </span>
                            <span className="block mt-1.5 pl-[30px] text-[12px] text-text-muted">
                              {source.fileType.toUpperCase()} · passage {source.chunkIndex} · {scorePercent}% match
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </article>
          )}

          {showAnswer && composer}
        </div>
      </div>

      {/* PDF Viewer Modal */}
      {selectedPdf && (
        <Suspense fallback={null}>
          <PdfViewerModal
            document={selectedPdf}
            onClose={() => setSelectedPdf(null)}
          />
        </Suspense>
      )}

      {/* Note Viewer Modal (Phase 5) */}
      {selectedNote && (
        <Suspense fallback={null}>
          <NoteViewerModal document={selectedNote} onClose={() => setSelectedNote(null)} />
        </Suspense>
      )}
    </div>
  );
};

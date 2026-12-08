import React from "react";
import { Search } from "lucide-react";
import type { DocumentFileType, EmbeddingStatus } from "../../types/document.types";

export type FilterOption = "all" | DocumentFileType | EmbeddingStatus;

interface DocumentToolbarProps {
  searchQuery: string;
  onSearchChange: (query: string) => void;
  activeFilter: FilterOption;
  onFilterChange: (filter: FilterOption) => void;
  totalCount: number;
  filteredCount: number;
  /** How many loaded documents each filter matches (shown on its chip). */
  filterCounts?: Partial<Record<FilterOption, number>>;
}

const TYPE_FILTERS: { label: string; value: FilterOption }[] = [
  { label: "All", value: "all" },
  { label: "PDF", value: "pdf" },
  { label: "Word", value: "docx" },
  { label: "Notes", value: "note" },
];

const STATUS_FILTERS: { label: string; value: FilterOption }[] = [
  { label: "Pending", value: "pending" },
  { label: "Indexing", value: "indexing" },
  { label: "Indexed", value: "indexed" },
  { label: "Failed", value: "failed" },
];

export const DocumentToolbar: React.FC<DocumentToolbarProps> = ({
  searchQuery,
  onSearchChange,
  activeFilter,
  onFilterChange,
  totalCount,
  filteredCount,
  filterCounts,
}) => {
  const renderChip = (filter: { label: string; value: FilterOption }) => {
    const isActive = activeFilter === filter.value;
    const count = filterCounts?.[filter.value];
    return (
      <button
        key={filter.value}
        type="button"
        aria-pressed={isActive}
        onClick={() => onFilterChange(filter.value)}
        className={`px-3 py-1 rounded-full border text-[13.5px] font-semibold whitespace-nowrap transition-colors shrink-0 cursor-pointer ${
          isActive
            ? "bg-accent-primary border-accent-primary text-on-accent"
            : "border-border-strong text-text-secondary hover:text-text-primary hover:border-text-secondary"
        }`}
      >
        {filter.label}
        {count !== undefined && <span className="ml-1 font-medium opacity-80">{count}</span>}
      </button>
    );
  };

  // A status chip shows only while some document is in that state (or it is the
  // active filter), so the row stays short; type chips always show.
  const visibleStatusFilters = STATUS_FILTERS.filter(
    (filter) =>
      !filterCounts || activeFilter === filter.value || (filterCounts[filter.value] ?? 0) > 0
  );

  return (
    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
      {/* Filter chips: by type, then by status */}
      <div role="group" aria-label="Filter documents" className="flex flex-wrap items-center gap-1.5">
        {TYPE_FILTERS.map(renderChip)}
        {visibleStatusFilters.length > 0 && (
          <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-border-strong" />
        )}
        {visibleStatusFilters.map(renderChip)}
      </div>

      {/* Search, with how many are shown */}
      <div className="flex items-center gap-3 lg:w-[300px] shrink-0">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search documents..."
            aria-label="Search documents by name"
            className="input-paper h-9 pl-9 pr-3 text-[13.5px]"
          />
        </div>
        <span className="text-[12px] font-semibold text-text-muted whitespace-nowrap" aria-live="polite">
          {filteredCount} of {totalCount}
        </span>
      </div>
    </div>
  );
};

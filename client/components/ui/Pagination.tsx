"use client";

import { useMemo } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";

export interface PaginationProps {
  /** Current 1-based page number */
  page: number;
  /** Total number of pages */
  totalPages: number;
  /** Total items count across all pages */
  totalItems: number;
  /** Number of items per page */
  pageSize: number;
  /** Callback triggered when page changes */
  onPageChange: (newPage: number) => void;
  /** Optional available page size choices */
  pageSizeOptions?: number[];
  /** Optional callback when page size changes */
  onPageSizeChange?: (newPageSize: number) => void;
  /** Plural noun for items, e.g. "athletes", "documents", "records" */
  itemLabel?: string;
  /** Whether data is currently loading */
  disabled?: boolean;
  /** Optional additional wrapper CSS classes */
  className?: string;
}

export default function Pagination({
  page,
  totalPages,
  totalItems,
  pageSize,
  onPageChange,
  pageSizeOptions,
  onPageSizeChange,
  itemLabel = "items",
  disabled = false,
  className = "",
}: PaginationProps) {
  const safeTotalPages = Math.max(1, totalPages);
  const currentPage = Math.min(Math.max(1, page), safeTotalPages);

  const startItem = totalItems === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const endItem = Math.min(currentPage * pageSize, totalItems);

  // Generate page numbers with smart ellipsis
  const pageNumbers = useMemo(() => {
    if (safeTotalPages <= 7) {
      return Array.from({ length: safeTotalPages }, (_, i) => i + 1);
    }

    if (currentPage <= 4) {
      return [1, 2, 3, 4, 5, "ellipsis-right", safeTotalPages];
    }

    if (currentPage >= safeTotalPages - 3) {
      return [
        1,
        "ellipsis-left",
        safeTotalPages - 4,
        safeTotalPages - 3,
        safeTotalPages - 2,
        safeTotalPages - 1,
        safeTotalPages,
      ];
    }

    return [
      1,
      "ellipsis-left",
      currentPage - 1,
      currentPage,
      currentPage + 1,
      "ellipsis-right",
      safeTotalPages,
    ];
  }, [currentPage, safeTotalPages]);

  // Don't render anything if there's no data and single empty page
  if (totalItems === 0 && safeTotalPages <= 1) {
    return null;
  }

  return (
    <div
      className={`flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t border-slate-200/80 ${className}`}
    >
      {/* Items range count & page size picker */}
      <div className="flex flex-wrap items-center gap-3 text-xs text-[#65748a]">
        <span>
          Showing{" "}
          <span className="font-bold text-[#102341]">{startItem}</span>–
          <span className="font-bold text-[#102341]">{endItem}</span> of{" "}
          <span className="font-bold text-[#102341]">{totalItems}</span>{" "}
          {itemLabel}
        </span>

        {pageSizeOptions && onPageSizeChange && pageSizeOptions.length > 1 && (
          <div className="inline-flex items-center gap-1.5 pl-3 border-l border-slate-200">
            <span className="text-[11px] text-slate-400">Per page:</span>
            <select
              value={pageSize}
              disabled={disabled}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-[#102341] outline-none focus:border-blue-400 disabled:opacity-60 cursor-pointer"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Pagination controls */}
      <div className="flex items-center gap-1">
        {/* First Page */}
        <button
          type="button"
          onClick={() => onPageChange(1)}
          disabled={disabled || currentPage <= 1}
          title="First page"
          className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[#102341] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
          aria-label="Go to first page"
        >
          <ChevronsLeft className="w-3.5 h-3.5" />
        </button>

        {/* Previous Page */}
        <button
          type="button"
          onClick={() => onPageChange(Math.max(1, currentPage - 1))}
          disabled={disabled || currentPage <= 1}
          title="Previous page"
          className="inline-flex items-center justify-center px-2.5 h-8 gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[#102341] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
          aria-label="Go to previous page"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Prev</span>
        </button>

        {/* Page Numbers */}
        <div className="flex items-center gap-1 mx-1">
          {pageNumbers.map((p, idx) => {
            if (typeof p === "string") {
              return (
                <span
                  key={`ellipsis-${idx}`}
                  className="px-1.5 text-xs text-slate-400 select-none"
                >
                  …
                </span>
              );
            }

            const isActive = p === currentPage;
            return (
              <button
                key={p}
                type="button"
                onClick={() => onPageChange(p)}
                disabled={disabled || isActive}
                className={`min-w-8 h-8 px-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  isActive
                    ? "bg-[#102341] text-white shadow-2xs cursor-default"
                    : "border border-slate-200 bg-white hover:bg-slate-50 text-[#102341]"
                }`}
                aria-current={isActive ? "page" : undefined}
                aria-label={`Page ${p}`}
              >
                {p}
              </button>
            );
          })}
        </div>

        {/* Next Page */}
        <button
          type="button"
          onClick={() => onPageChange(Math.min(safeTotalPages, currentPage + 1))}
          disabled={disabled || currentPage >= safeTotalPages}
          title="Next page"
          className="inline-flex items-center justify-center px-2.5 h-8 gap-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[#102341] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
          aria-label="Go to next page"
        >
          <span className="hidden sm:inline">Next</span>
          <ChevronRight className="w-3.5 h-3.5" />
        </button>

        {/* Last Page */}
        <button
          type="button"
          onClick={() => onPageChange(safeTotalPages)}
          disabled={disabled || currentPage >= safeTotalPages}
          title="Last page"
          className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[#102341] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
          aria-label="Go to last page"
        >
          <ChevronsRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

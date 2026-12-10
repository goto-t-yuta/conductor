import React, { useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { t, type UiLocale } from "../../shared/i18n.js";

const ROWS_PER_PAGE = 100;
const CELL_CLASS = "max-w-[28rem] whitespace-pre-wrap [overflow-wrap:anywhere] px-3 py-1.5 text-left align-top";
const PAGE_BUTTON_CLASS = "rounded p-1 enabled:cursor-pointer enabled:hover:bg-zinc-200 dark:enabled:hover:bg-zinc-700 disabled:opacity-40";

export const CsvTable: React.FC<{ rows: string[][]; fileName: string; locale: UiLocale }> = ({
  rows,
  fileName,
  locale,
}) => {
  const [pageIndex, setPageIndex] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  if (rows.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-[12px] text-zinc-500 dark:text-zinc-400">
        {t(locale, "csv.empty")}
      </div>
    );
  }

  const rowCount = rows.length - 1;
  const lastPage = Math.max(0, Math.ceil(rowCount / ROWS_PER_PAGE) - 1);
  const page = Math.min(pageIndex, lastPage);
  const start = page * ROWS_PER_PAGE + 1;
  const end = Math.min(start + ROWS_PER_PAGE - 1, rowCount);

  function changePage(nextPage: number) {
    setPageIndex(nextPage);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  return (
    <>
      <div
        ref={scrollRef}
        tabIndex={0}
        role="region"
        aria-label={fileName}
        className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500"
      >
        <table data-testid="csv-table" className="w-max min-w-full border-separate border-spacing-0 text-[12px] text-zinc-800 dark:text-zinc-200">
          <thead className="sticky top-0 bg-zinc-100 text-zinc-900 dark:bg-[#1b202b] dark:text-zinc-100">
            <tr>
              {rows[0]!.map((header, index) => (
                <th key={index} scope="col" className={`${CELL_CLASS} border-b border-zinc-300 font-semibold dark:border-zinc-700`}>
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, end + 1).map((row, index) => (
              <tr key={start + index} className="even:bg-zinc-50 hover:bg-zinc-100 dark:even:bg-zinc-900/45 dark:hover:bg-zinc-800/60">
                {row.map((cell, column) => (
                  <td key={column} className={`${CELL_CLASS} border-b border-zinc-200/70 dark:border-zinc-800/80`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lastPage > 0 && (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50 px-3 py-1 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-[#171b24] dark:text-zinc-300">
          <span aria-live="polite" className="tabular-nums">
            {t(locale, "csv.rowRange", { start, end, total: rowCount })}
          </span>
          <button type="button" aria-label={t(locale, "csv.previousPage")} disabled={page === 0} onClick={() => changePage(page - 1)} className={PAGE_BUTTON_CLASS}>
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" aria-label={t(locale, "csv.nextPage")} disabled={page === lastPage} onClick={() => changePage(page + 1)} className={PAGE_BUTTON_CLASS}>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
};

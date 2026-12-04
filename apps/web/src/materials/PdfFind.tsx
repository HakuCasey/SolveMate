import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useSearch, useSearchState } from "@embedpdf/react/search";
import styles from "./MaterialReader.module.css";

export function PdfFind({
  query,
  onQuery,
  onClose,
}: {
  query: string;
  onQuery: (query: string) => void;
  onClose: () => void;
}) {
  const search = useSearch();
  const state = useSearchState((value) => value);
  const [error, setError] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const text = query.trim();
    if (!text) return;
    const run = new AbortController();
    const timer = window.setTimeout(() => {
      void search.search({ text }, { signal: run.signal }).then(
        () => {
          if (!run.signal.aborted) search.revealActiveHit();
        },
        () => {
          if (!run.signal.aborted) setError(true);
        },
      );
    }, 130);
    return () => {
      window.clearTimeout(timer);
      run.abort();
      search.clear();
    };
  }, [query, search]);

  const searching =
    state.status === "searching" || (!!query.trim() && !state.query);
  return (
    <form
      className={styles.pdfFind}
      role="search"
      aria-label="在资料中查找"
      onSubmit={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
        if (event.key === "Enter" && event.target === input.current) {
          event.preventDefault();
          if (event.shiftKey) search.previousHit();
          else search.nextHit();
        }
      }}
    >
      <input
        ref={input}
        aria-label="查找文字"
        placeholder="查找文字"
        value={query}
        onChange={(event) => {
          setError(false);
          onQuery(event.target.value);
        }}
      />
      <output aria-live="polite">
        {error || state.status === "error"
          ? "查找失败"
          : searching
            ? "查找中"
            : state.hitCount
              ? `${state.activeHitIndex + 1} / ${state.hitCount}`
              : query.trim()
                ? "无匹配"
                : ""}
      </output>
      <button
        type="button"
        aria-label="上一个匹配"
        title="上一个匹配"
        disabled={!state.hitCount}
        onClick={() => search.previousHit()}
      >
        <ChevronUp aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="下一个匹配"
        title="下一个匹配"
        disabled={!state.hitCount}
        onClick={() => search.nextHit()}
      >
        <ChevronDown aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label="关闭查找"
        title="关闭查找"
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </button>
    </form>
  );
}

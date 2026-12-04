import { Search } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./DiscoveryPage.module.css";

export function DiscoveryToolbar({
  title,
  query,
  onQuery,
  children,
}: {
  title: string;
  query: string;
  onQuery: (value: string) => void;
  children?: ReactNode;
}) {
  return (
    <header className={styles.toolbar}>
      <h1>{title}</h1>
      <form
        className={styles.search}
        role="search"
        aria-label={`搜索${title}`}
        onSubmit={(event) => {
          event.preventDefault();
          onQuery(
            String(new FormData(event.currentTarget).get("query") ?? "").trim(),
          );
        }}
      >
        <input
          name="query"
          aria-label={`搜索${title}`}
          defaultValue={query}
          onKeyDown={(event) => {
            // 中文输入法确认候选词的回车不提交搜索。
            if (
              event.key === "Enter" &&
              (event.nativeEvent.isComposing || event.keyCode === 229)
            )
              event.preventDefault();
          }}
        />
        <button type="submit" aria-label="搜索" title="搜索">
          <Search aria-hidden="true" />
        </button>
      </form>
      <div className={styles.actions}>{children}</div>
    </header>
  );
}

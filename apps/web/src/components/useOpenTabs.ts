import { useCallback, useState } from "react";

/** 当前窗口的页签及选中项；阅读位置仍由调用方保存。 */
export function useOpenTabs<T>(keyFor: (item: T) => string) {
  const [tabs, setTabs] = useState<{ items: T[]; activeKey: string | null }>({
    items: [],
    activeKey: null,
  });

  const open = useCallback(
    (item: T) => {
      const key = keyFor(item);
      setTabs((previous) => {
        if (previous.activeKey === key) return previous;
        return {
          items: previous.items.some((entry) => keyFor(entry) === key)
            ? previous.items
            : [...previous.items, item],
          activeKey: key,
        };
      });
    },
    [keyFor],
  );

  function close(key: string, activeKey = tabs.activeKey) {
    return closeWhere((entry) => keyFor(entry) === key, activeKey);
  }

  function closeWhere(
    matches: (item: T) => boolean,
    activeKey = tabs.activeKey,
  ) {
    const index = tabs.items.findIndex((entry) => keyFor(entry) === activeKey);
    const remaining = tabs.items.filter((entry) => !matches(entry));
    if (remaining.length === tabs.items.length) return undefined;
    const closingActive = index >= 0 && matches(tabs.items[index]);
    // 选中项关闭时，优先选右侧尚未关闭的邻居。
    const replacement = closingActive
      ? (tabs.items.slice(index + 1).find((item) => !matches(item)) ??
        remaining.at(-1) ??
        null)
      : undefined;
    setTabs({
      items: remaining,
      activeKey:
        replacement === undefined
          ? activeKey
          : replacement === null
            ? null
            : keyFor(replacement),
    });
    return replacement;
  }

  return {
    ...tabs,
    active: tabs.items.find((entry) => keyFor(entry) === tabs.activeKey),
    open,
    close,
    closeWhere,
  };
}

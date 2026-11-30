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
    const index = tabs.items.findIndex((entry) => keyFor(entry) === key);
    if (index < 0) return undefined;
    const remaining = tabs.items.filter((entry) => keyFor(entry) !== key);
    const replacement = remaining[index] ?? remaining[index - 1] ?? null;
    setTabs({
      items: remaining,
      activeKey:
        key === activeKey
          ? replacement === null
            ? null
            : keyFor(replacement)
          : activeKey,
    });
    return key === activeKey ? replacement : undefined;
  }

  return {
    ...tabs,
    active: tabs.items.find((entry) => keyFor(entry) === tabs.activeKey),
    open,
    close,
  };
}

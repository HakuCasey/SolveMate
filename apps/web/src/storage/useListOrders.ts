import { useCallback, useEffect, useRef, useState } from "react";
import { DataRequestError, isStaleData } from "../refresh/errors";
import { dataEqual } from "../refresh/merge";
import { useRefreshResource } from "../refresh/useDataRefresh";
import {
  moveEntries,
  orderEntries,
  type EntryMove,
} from "../state/entry-order";
import { localRequest, remember, userCache } from "./local-client";

interface ListOrderSnapshot {
  storeId: string;
  orders: Record<string, string[]>;
}
const cacheKey = "list-orders";

/** 由系统计算默认顺序的列表，只保存用户实际调整过的条目编号。 */
export function useListOrders() {
  const current = useRef<ListOrderSnapshot | null>(null);
  const revision = useRef(0);
  const [state, setState] = useState<ListOrderSnapshot | null>(null);

  const update = useCallback((snapshot: ListOrderSnapshot) => {
    current.current = snapshot;
    setState(snapshot);
    void remember(cacheKey, snapshot);
  }, []);

  const refresh = useCallback(async () => {
    const request = ++revision.current;
    const response = await localRequest("/list-orders");
    const snapshot = (await response.json()) as ListOrderSnapshot;
    if (request === revision.current) update(snapshot);
  }, [update]);
  useRefreshResource("listOrders", refresh);
  useEffect(() => {
    let active = true;
    void refresh().catch(async () => {
      const cached = await userCache
        .get<ListOrderSnapshot>(cacheKey)
        .catch(() => undefined);
      if (active && !current.current && cached) update(cached);
    });
    return () => {
      active = false;
    };
  }, [refresh, update]);

  function arranged<T extends { id: string }>(scope: string, items: T[]): T[] {
    const ids = state?.orders[scope];
    return ids ? orderEntries(items, ids) : items;
  }

  async function move<T extends { id: string }>(
    scope: string,
    displayed: T[],
    action: EntryMove,
  ) {
    if (!current.current) await refresh();
    const snapshot = current.current;
    if (!snapshot) throw new Error("尚未读取到条目顺序，请重试。");
    // 在当前可见位置调整。实例间的不同顺序由服务器按列表检验。
    const expected = snapshot.orders[scope] ?? null;
    const ordering = expected ? orderEntries(displayed, expected) : displayed;
    const next = moveEntries(ordering, action);
    if (next === ordering) return;
    try {
      const response = await localRequest("/list-orders", {
        method: "PUT",
        body: JSON.stringify({
          scope,
          ids: next.map(({ id }) => id),
          expected,
          storeId: snapshot.storeId,
        }),
      });
      const saved = (await response.json()) as {
        storeId: string;
        ids: string[];
      };
      const latest = current.current;
      if (latest?.storeId !== saved.storeId)
        throw new DataRequestError(
          "本机数据目录已变化，请在当前列表重新拖动。",
          "revision_conflict",
          409,
        );
      // 写入回执返回前，另一窗口的更新可能已由刷新读入。
      if (!dataEqual(latest.orders[scope] ?? null, expected)) return;
      revision.current++;
      update({ ...latest, orders: { ...latest.orders, [scope]: saved.ids } });
    } catch (error) {
      if (isStaleData(error)) await refresh().catch(() => undefined);
      throw error;
    }
  }
  return { arranged, move, orders: state?.orders };
}

export type ListOrders = ReturnType<typeof useListOrders>;

import { useState, type ReactNode } from "react";
import { ChevronDown, Pencil } from "lucide-react";
import { CommunityIcon } from "../components/CommunityIcon";
import styles from "./SkillEditor.module.css";
/** 来源只由技能元数据决定；收起列表不会改变编辑对象或对话。 */
export function SkillGroups<
  T extends { id: string; source: "user" | "official" },
>({
  items,
  selectedId,
  children,
}: {
  items: T[];
  selectedId?: string | null;
  children: (item: T, count: number) => ReactNode;
}) {
  const [collapsed, setCollapsed] = useState<
    Record<"user" | "official", string | null>
  >({ user: null, official: null });
  const selectedSource = items.find((item) => item.id === selectedId)?.source;
  return (["user", "official"] as const).map((source) => {
    const group = items.filter((item) => item.source === source);
    // 新建或复制进入收起的分组时显示新条目；主动收起当前项仍然有效。
    const hidden =
      collapsed[source] !== null &&
      (selectedSource !== source || collapsed[source] === (selectedId ?? ""));
    const Icon = source === "user" ? Pencil : CommunityIcon;
    return (
      <section key={source} className={styles.group}>
        <button
          type="button"
          className={styles.groupHeading}
          aria-expanded={!hidden}
          onClick={() =>
            setCollapsed((current) => ({
              ...current,
              [source]: hidden ? null : (selectedId ?? ""),
            }))
          }
        >
          <Icon aria-hidden="true" />
          <span>{source === "user" ? "自定义" : "社区"}</span>
          <ChevronDown
            aria-hidden="true"
            className={hidden ? styles.collapsed : undefined}
          />
        </button>
        {!hidden && (
          <div>
            {group.map((item) => children(item, group.length))}
            {!group.length && <p className={styles.groupEmpty}>暂无技能</p>}
          </div>
        )}
      </section>
    );
  });
}

import { useState } from "react";
import {
  ChevronDown,
  MessagesSquare,
  SquarePen,
  CornerUpLeft,
} from "lucide-react";
import {
  conversationLimits,
  type AppData,
  type Conversation,
  type Robot,
} from "@solvemate/contracts";
import type { LearningRelations } from "../reading/relations";
import {
  conversationDraft,
  conversationDraftKey,
} from "../state/conversation-drafts";
import { PaneHeader } from "./PaneHeader";
import listRow from "./ListRow.module.css";
import styles from "./ConversationList.module.css";
import { useListReorder } from "./useListReorder";
import { ReorderError, ReorderGrip } from "./ReorderGrip";
import type { ListOrders } from "../storage/useListOrders";
import {
  ConversationActions,
  type ConversationActionsProps,
} from "./ConversationActions";

interface Props extends ConversationActionsProps {
  relations: LearningRelations;
  robots: Robot[];
  drafts: AppData["drafts"];
  activeId: string | null;
  onOpen: (conversation: Conversation) => void;
  onReturn: (conversation: Conversation) => void;
  onNew: () => void;
  orders: ListOrders;
}

const activeScope = "conversations:active";
const archivedScope = "conversations:archived";

export function ConversationList({
  relations,
  conversations,
  robots,
  drafts,
  activeId,
  onOpen,
  onReturn,
  onNew,
  onUpdate,
  onDelete,
  orders,
}: Props) {
  const [activeOpen, setActiveOpen] = useState(true);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const active = conversations
    .filter((item) => item.status === "active")
    .toSorted(
      (a, b) =>
        (b.lastActivityAt ?? b.createdAt ?? 0) -
        (a.lastActivityAt ?? a.createdAt ?? 0),
    );
  const archived = conversations.filter((item) => item.status === "archived");
  const reorder = useListReorder((scope, move) =>
    orders.move(scope, scope === activeScope ? active : archived, move),
  );
  function renderItem(conversation: Conversation) {
    const isActive = conversation.status === "active";
    const scope = isActive ? activeScope : archivedScope;
    const source = conversation.material ?? conversation.selection;
    const destination = conversation.research
      ? conversation.research.kind === "question-research"
        ? "返回教研室"
        : "返回技能"
      : conversation.noteId
        ? "返回笔记"
        : source
          ? "返回阅读"
          : null;
    const context = source
      ? relations.material(source).context
      : conversation.research?.kind === "skill-trial"
        ? "技能测试"
        : "普通对话";
    // 直接显示最近一次提问的原文，省略只由样式处理，不生成或保存摘要。
    const draft = conversationDraft(
      drafts?.[conversationDraftKey(conversation.id)],
    );
    const lastQuestion =
      conversation.messages.findLast((item) => item.role === "user")?.content ??
      (draft.text.trim() ||
        draft.references[0]?.reference.title ||
        "还没有提问");
    const label = conversation.label || "无标签";
    return (
      <ConversationActions
        key={conversation.id}
        conversation={conversation}
        conversations={conversations}
        onUpdate={onUpdate}
        onDelete={onDelete}
      >
        <div
          className={listRow.row}
          data-active={conversation.id === activeId}
          {...reorder.rowProps(conversation.id, scope)}
        >
          {(isActive ? active : archived).length > 1 && (
            <ReorderGrip name={conversation.title} reorder={reorder} />
          )}
          <button
            className={listRow.control}
            aria-label={conversation.title}
            aria-pressed={conversation.id === activeId}
            onClick={() => onOpen(conversation)}
          >
            <MessagesSquare aria-hidden="true" />
            <span className={listRow.copy}>
              <span className={styles.titleRow}>
                <strong className={styles.title} title={conversation.title}>
                  {conversation.title}
                </strong>
                <span
                  className={styles.label}
                  data-important={label === "重要"}
                >
                  {label}
                </span>
              </span>
              <small
                className={styles.details}
                title={`${context} · ${lastQuestion}`}
              >
                <span className={styles.context}>{context}</span>
                <span aria-hidden="true">·</span>
                <span className={styles.preview}>{lastQuestion}</span>
              </small>
            </span>
          </button>
          {conversation.status === "active" && destination && (
            <button
              className={styles.returnButton}
              aria-label={`${destination}：${conversation.title}`}
              onClick={() => onReturn(conversation)}
            >
              <CornerUpLeft aria-hidden="true" />
              {destination}
            </button>
          )}
        </div>
      </ConversationActions>
    );
  }

  return (
    <section className={styles.library} aria-label="会话列表">
      <PaneHeader
        sidebarToggle
        icon={MessagesSquare}
        title="对话"
        detail={`${active.length + archived.length}`}
        actions={
          <button type="button" disabled={!robots.length} onClick={onNew}>
            <SquarePen aria-hidden="true" />
            新建对话
          </button>
        }
      />
      {/* 两组分别滚动，归档入口不会被进行中的条目推到窗口外。 */}
      <div className={styles.groups}>
        <section className={styles.group} data-open={activeOpen}>
          <button
            className={styles.groupHeading}
            aria-expanded={activeOpen}
            aria-controls="active-conversations"
            onClick={() => setActiveOpen(!activeOpen)}
          >
            <ChevronDown aria-hidden="true" />
            <span>进行中</span>
            <small>
              {active.length}/{conversationLimits.active}
            </small>
          </button>
          <div
            className={styles.list}
            id="active-conversations"
            hidden={!activeOpen}
            data-reorder-scroll
            data-reorder-scope={activeScope}
          >
            <ReorderError reorder={reorder} scope={activeScope} />
            {active.length ? (
              orders.arranged(activeScope, active).map(renderItem)
            ) : (
              <p className={styles.empty}>暂无进行中的对话</p>
            )}
          </div>
        </section>
        <section className={styles.group} data-open={archivedOpen}>
          <button
            className={styles.groupHeading}
            aria-expanded={archivedOpen}
            aria-controls="archived-conversations"
            onClick={() => setArchivedOpen(!archivedOpen)}
          >
            <ChevronDown aria-hidden="true" />
            <span>已归档</span>
            <small>{archived.length}</small>
          </button>
          <div
            className={styles.list}
            id="archived-conversations"
            hidden={!archivedOpen}
            data-reorder-scroll
            data-reorder-scope={archivedScope}
          >
            <ReorderError reorder={reorder} scope={archivedScope} />
            {archived.length ? (
              orders.arranged(archivedScope, archived).map(renderItem)
            ) : (
              <p className={styles.empty}>暂无已归档的对话</p>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}

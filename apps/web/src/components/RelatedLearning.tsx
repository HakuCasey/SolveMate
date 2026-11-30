import { useState } from "react";
import { Popover } from "radix-ui";
import {
  FileText,
  Link2,
  MessagesSquare,
  NotebookPen,
  type LucideIcon,
} from "lucide-react";
import { locationForOrigin } from "@solvemate/contracts";
import type {
  Conversation,
  LearningLocation,
  MessageSource,
  Note,
} from "@solvemate/contracts";
import {
  learningMaterialId,
  type LearningRelations,
} from "../reading/relations";
import { PopoverPanel } from "./PopoverPanel";
import styles from "./RelatedLearning.module.css";

type Target =
  | {
      kind: "material";
      source: LearningLocation;
      onNote: (note: Note) => void;
      onCreateNote: (source: LearningLocation) => void;
    }
  | {
      kind: "note";
      note: Note;
      onLocation: (source: LearningLocation) => void;
      onMessage: (source: MessageSource) => void;
    };

interface ReferenceEntryData {
  id: string | number;
  icon: LucideIcon;
  title: string;
  detail?: string;
  disabled?: boolean;
  onClick: () => void;
}
function ReferenceEntry({
  icon: Icon,
  title,
  detail,
  disabled,
  onClick,
}: Omit<ReferenceEntryData, "id">) {
  return (
    <button
      type="button"
      className={styles.entry}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon aria-hidden="true" />
      <span className={styles.entryTitle} title={title}>
        {title}
      </span>
      {detail && <small className={styles.entryDetail}>{detail}</small>}
    </button>
  );
}

function referenceGroups(target: Target, relations: LearningRelations) {
  if (target.kind === "note") {
    const { origins, conversations } = relations.relatedToNote(target.note);
    return {
      title: target.note.title,
      icon: NotebookPen,
      conversations,
      sourceLabel: "来源",
      sourceIcon: Link2,
      sources: origins.map(
        (
          { label, location, message, available },
          index,
        ): ReferenceEntryData => ({
          id: index,
          title: label,
          icon: message ? MessagesSquare : FileText,
          detail: available ? undefined : "不可用",
          disabled: !available,
          onClick: () => {
            if (message) target.onMessage(message);
            else if (location) target.onLocation(location);
          },
        }),
      ),
      noSources: "暂无来源",
    };
  }

  const material = relations.material(target.source);
  const { notes, conversations } = relations.related(target.source);
  return {
    title: material.title,
    icon: FileText,
    conversations,
    sourceLabel: "笔记",
    sourceIcon: NotebookPen,
    sources: notes.map((note): ReferenceEntryData => {
      const origin = note.origins
        .map(locationForOrigin)
        .find((source) => source && learningMaterialId(source) === material.id);
      return {
        id: note.id,
        title: note.title,
        icon: NotebookPen,
        detail: origin ? relations.material(origin).position : undefined,
        onClick: () => target.onNote(note),
      };
    }),
    noSources: "暂无相关笔记",
  };
}

export function RelatedLearning({
  target,
  relations,
  onConversation,
}: {
  target: Target;
  relations: LearningRelations;
  onConversation: (conversation: Conversation) => void;
}) {
  const [open, setOpen] = useState(false);
  const {
    title,
    icon,
    conversations,
    sources,
    sourceLabel,
    sourceIcon: SourceIcon,
    noSources,
  } = referenceGroups(target, relations);
  const [tab, setTab] = useState<"conversations" | "sources">(
    target.kind === "note" && (sources.length || !conversations.length)
      ? "sources"
      : "conversations",
  );
  function choose(action: () => void) {
    setOpen(false);
    action();
  }
  const entries =
    tab === "sources"
      ? sources
      : conversations.map((item): ReferenceEntryData => ({
          id: item.id,
          title: item.title,
          icon: MessagesSquare,
          detail: item.status === "archived" ? "已归档" : "进行中",
          onClick: () => onConversation(item),
        }));
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className={styles.trigger}
        aria-label="双向引用"
        title="双向引用"
      >
        <Link2 aria-hidden="true" />
        <span className={styles.triggerLabel}>双向引用</span>
        <span>{conversations.length + sources.length}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <PopoverPanel
          title={title}
          icon={icon}
          width={340}
          maxWidth={340}
          closeLabel="关闭双向引用"
          className={styles.popover}
          align="end"
          side="top"
          sideOffset={8}
          collisionPadding={12}
        >
          <div className={styles.tabs} role="group" aria-label="引用类型">
            <button
              type="button"
              aria-pressed={tab === "conversations"}
              onClick={() => setTab("conversations")}
            >
              <MessagesSquare aria-hidden="true" />
              对话 {conversations.length}
            </button>
            <button
              type="button"
              aria-pressed={tab === "sources"}
              onClick={() => setTab("sources")}
            >
              <SourceIcon aria-hidden="true" />
              {sourceLabel} {sources.length}
            </button>
          </div>
          <div className={styles.entries}>
            {entries.length ? (
              entries.map(({ id, onClick, ...entry }) => (
                <ReferenceEntry
                  key={id}
                  {...entry}
                  onClick={() => choose(onClick)}
                />
              ))
            ) : (
              <p className={styles.empty}>
                {tab === "sources" ? noSources : "暂无相关对话"}
              </p>
            )}
          </div>
          {target.kind === "material" && (
            <button
              type="button"
              className={styles.create}
              onClick={() => choose(() => target.onCreateNote(target.source))}
            >
              <NotebookPen aria-hidden="true" />
              记录笔记
            </button>
          )}
        </PopoverPanel>
      </Popover.Portal>
    </Popover.Root>
  );
}

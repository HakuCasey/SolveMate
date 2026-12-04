import { useState } from "react";
import { Popover } from "radix-ui";
import {
  ChevronRight,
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
      {!disabled && <ChevronRight aria-hidden="true" />}
    </button>
  );
}

function referenceGroups(target: Target, relations: LearningRelations) {
  if (target.kind === "note") {
    const { origins, conversations } = relations.relatedToNote(target.note);
    return {
      conversations,
      sourceLabel: "来源",
      sources: origins.map(
        (
          { title, detail, location, message, available },
          index,
        ): ReferenceEntryData => ({
          id: index,
          title,
          icon: message ? MessagesSquare : FileText,
          detail: available ? detail : "不可用",
          disabled: !available,
          onClick: () => {
            if (message) target.onMessage(message);
            else if (location) target.onLocation(location);
          },
        }),
      ),
    };
  }

  const material = relations.material(target.source);
  const { notes, conversations } = relations.related(target.source);
  return {
    conversations,
    sourceLabel: "笔记",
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
  const { conversations, sources, sourceLabel } = referenceGroups(
    target,
    relations,
  );
  function choose(action: () => void) {
    setOpen(false);
    action();
  }
  const groups = [
    { label: sourceLabel, entries: sources },
    {
      label: "对话",
      entries: conversations.map((item): ReferenceEntryData => ({
        id: item.id,
        title: item.title,
        icon: MessagesSquare,
        detail: item.status === "archived" ? "已归档" : undefined,
        onClick: () => onConversation(item),
      })),
    },
  ].filter(({ entries }) => entries.length);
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
          title="双向引用"
          icon={Link2}
          width={300}
          maxWidth={300}
          padding={9}
          closeLabel="关闭双向引用"
          className={styles.popover}
          align="end"
          side="top"
          sideOffset={8}
          collisionPadding={12}
        >
          <div className={styles.entries}>
            {groups.length ? (
              groups.map(({ label, entries }) => (
                <section
                  key={label}
                  aria-label={label}
                  className={styles.group}
                >
                  {groups.length > 1 && <h3>{label}</h3>}
                  {entries.map(({ id, onClick, ...entry }) => (
                    <ReferenceEntry
                      key={id}
                      {...entry}
                      onClick={() => choose(onClick)}
                    />
                  ))}
                </section>
              ))
            ) : (
              <p className={styles.empty}>暂无引用</p>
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

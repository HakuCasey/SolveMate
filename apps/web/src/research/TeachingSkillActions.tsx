import { useState, type ReactElement } from "react";
import { ContextMenu } from "radix-ui";
import { Copy, Pencil, Trash2 } from "lucide-react";
import type { TeachingSkill } from "@solvemate/contracts";
import { RenameDialog } from "../components/RenameDialog";
import { ConfirmDeleteDialog } from "../components/ConfirmDeleteDialog";
import menu from "../materials/MaterialActions.module.css";
import { skillTitle } from "./state";
import type { TeachingSkills } from "./useTeachingSkills";

export function TeachingSkillActions({
  skill,
  entry,
  beforeAction,
  onCopied,
  skills,
  children,
  onRenamed,
  onDeleted,
}: {
  skill?: TeachingSkill;
  entry?: { id: string; title: string };
  beforeAction?: () => void;
  onCopied?: (id: string) => void;
  skills: TeachingSkills;
  children: ReactElement;
  onRenamed?: (name: string) => void;
  onDeleted?: () => void;
}) {
  const [action, setAction] = useState<{
    kind: "rename" | "delete";
    name: string;
  } | null>(null);
  const target =
    entry ?? (skill ? { id: skill.id, title: skillTitle(skill) } : undefined);
  if (!target) return children;
  const name = target.title;
  return (
    <>
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={menu.menu} collisionPadding={12}>
            <ContextMenu.Item
              className={menu.menuItem}
              disabled={!!skills.busy}
              onSelect={() => {
                beforeAction?.();
                void skills
                  .copy(target.id)
                  .then((id) => onCopied?.(id))
                  .catch(() => {});
              }}
            >
              <Copy />
              复制
            </ContextMenu.Item>
            <ContextMenu.Item
              className={menu.menuItem}
              disabled={!!skills.busy}
              onSelect={() => setAction({ kind: "rename", name })}
            >
              <Pencil />
              重命名
            </ContextMenu.Item>
            <ContextMenu.Item
              className={`${menu.menuItem} ${menu.dangerText}`}
              disabled={!!skills.busy}
              onSelect={() => setAction({ kind: "delete", name })}
            >
              <Trash2 />
              删除
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {action?.kind === "rename" && (
        <RenameDialog
          name={action.name}
          maxLength={80}
          onSave={async (title) => {
            beforeAction?.();
            await skills.rename(target.id, title, action.name);
            onRenamed?.(title);
          }}
          onClose={() => setAction(null)}
        />
      )}
      {action?.kind === "delete" && (
        <ConfirmDeleteDialog
          title="删除技能"
          description={`删除“${action.name}”？已有对话保留。`}
          onConfirm={async () => {
            beforeAction?.();
            await skills.remove(target.id);
            onDeleted?.();
          }}
          onClose={() => setAction(null)}
        />
      )}
    </>
  );
}

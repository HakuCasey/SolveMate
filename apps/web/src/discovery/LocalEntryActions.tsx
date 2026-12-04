import { useState } from "react";
import { DropdownMenu } from "radix-ui";
import { Copy, Ellipsis, Pencil, Trash2 } from "lucide-react";
import { ConfirmDeleteDialog } from "../components/ConfirmDeleteDialog";
import type { LocalEntry, LocalDiscovery } from "./local-entries";
import menu from "../materials/MaterialActions.module.css";

export function LocalEntryActions({
  entry,
  storeId,
  onEdit,
  onCopy,
  onDelete,
}: {
  entry: LocalEntry;
  storeId: string;
  onEdit: () => void;
  onCopy: () => void;
  onDelete: LocalDiscovery["save"];
}) {
  const [deleting, setDeleting] = useState<{
    entry: LocalEntry;
    storeId: string;
  } | null>(null);
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button title="更多操作" aria-label="更多操作">
            <Ellipsis aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className={menu.menu}
            align="end"
            collisionPadding={12}
          >
            <DropdownMenu.Item className={menu.menuItem} onSelect={onEdit}>
              <Pencil />
              编辑
            </DropdownMenu.Item>
            <DropdownMenu.Item className={menu.menuItem} onSelect={onCopy}>
              <Copy />
              复制
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={`${menu.menuItem} ${menu.dangerText}`}
              onSelect={() => setDeleting({ entry, storeId })}
            >
              <Trash2 />
              删除
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {deleting && (
        <ConfirmDeleteDialog
          title="删除内容"
          description={`确定删除「${deleting.entry.title}」？`}
          onClose={() => setDeleting(null)}
          onConfirm={() =>
            onDelete(
              deleting.entry.id,
              null,
              deleting.entry.revision,
              deleting.storeId,
            )
          }
        />
      )}
    </>
  );
}

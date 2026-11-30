import { MessageSquarePlus, NotebookPen } from "lucide-react";
import type { SelectionAction } from "./SelectionActions";

export function SelectionActionButtons({
  onAdd,
  allowNote = true,
  disabled = false,
  error,
}: {
  onAdd: (action: SelectionAction) => void;
  allowNote?: boolean;
  disabled?: boolean;
  error: string;
}) {
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => onAdd("chat")}
      >
        <MessageSquarePlus aria-hidden="true" />
        添加到侧边对话
      </button>
      {allowNote && (
        <button
          type="button"
          disabled={disabled}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onAdd("note")}
        >
          <NotebookPen aria-hidden="true" />
          添加到笔记
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

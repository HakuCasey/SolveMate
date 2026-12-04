import { useState, type ReactElement } from "react";
import type { Conversation, Material, Note } from "@solvemate/contracts";
import type { SubjectDirectory } from "../state/subjects";
import { materialCourse } from "../reading/library";
import { useEditRevision } from "../refresh/useEditRevision";
import type { LearningRelations } from "../reading/relations";
import type { PersonalMaterials } from "./useMaterials";
import {
  MaterialActionMenu,
  MaterialActionDialog,
  type MaterialAction,
} from "./MaterialActionControls";

export type MaterialNavigation = {
  relations: LearningRelations;
  onConversation: (item: Conversation) => void;
  onNote: (item: Note) => void;
  onRemoved: (item: Material) => void;
};

export function MaterialActions({
  item,
  directory,
  library,
  navigation,
  children,
}: {
  item: Material;
  directory: SubjectDirectory;
  library: PersonalMaterials;
  navigation?: MaterialNavigation;
  children: ReactElement;
}) {
  // 打开窗口时保留修订号，后台处理或其他页面的更新不能绕过冲突检查。
  const [action, setAction] = useState<{
    kind: MaterialAction;
    item: Material;
  } | null>(null);
  return (
    <>
      <MaterialActionMenu
        listed={item.deletedAt == null}
        unit="资料"
        disabled={!!action}
        onAction={(kind) => setAction({ kind, item })}
      >
        {children}
      </MaterialActionMenu>
      {action && (
        <SavedMaterialDialog
          action={action}
          directory={directory}
          library={library}
          navigation={navigation}
          onClose={() => setAction(null)}
        />
      )}
    </>
  );
}

function SavedMaterialDialog({
  action,
  directory,
  library,
  navigation,
  onClose,
}: {
  action: { kind: MaterialAction; item: Material };
  directory: SubjectDirectory;
  library: PersonalMaterials;
  navigation?: MaterialNavigation;
  onClose: () => void;
}) {
  const getRevision = useEditRevision(
    action.item,
    library.items.find(
      (item) => item.id === action.item.id && item.deletedAt == null,
    ),
  );
  const references =
    action.kind === "delete" && navigation
      ? navigation.relations
          .referencesForDeletion(action.item.id)
          .map((group) => ({
            label: group.label,
            rows: group.records.map(({ item, pages }) => ({
              id: item.id,
              title: item.title,
              pages,
              open: () =>
                "messages" in item
                  ? navigation.onConversation(item)
                  : navigation.onNote(item),
            })),
          }))
      : [];
  return (
    <MaterialActionDialog
      unit="资料"
      action={action.kind}
      id={action.item.id}
      initialTitle={action.item.title}
      initialSubjectId={materialCourse(action.item, directory)}
      directory={directory}
      deletion={
        action.kind === "delete"
          ? {
              allowCopies: action.item.source === "personal",
              references,
            }
          : undefined
      }
      onClose={onClose}
      onSubmit={async (title, subjectId, deleteCopies) => {
        const item = { ...action.item, revision: getRevision() };
        if (action.kind === "rename") await library.rename(item, title);
        else if (action.kind === "move")
          await library.assignCourse(item, subjectId);
        else await library.remove(item, deleteCopies, navigation?.onRemoved);
      }}
    />
  );
}

import { useRef, useState, type ReactNode } from "react";
import { FileUp, FlaskConical, Plus, Sparkles } from "lucide-react";
import type { SkillDraft, TeachingSkill } from "@solvemate/contracts";
import { useSaveFeedback } from "../components/SaveFeedback";
import { EditorSaveBar } from "../components/EditorSaveBar";
import { useListReorder } from "../components/useListReorder";
import { ReorderError, ReorderGrip } from "../components/ReorderGrip";
import { ConfirmDeleteDialog } from "../components/ConfirmDeleteDialog";
import listRow from "../components/ListRow.module.css";
import {
  ResizableTextFields,
  ResetTextFieldHeights,
} from "../components/ResizableTextFields";
import { useTextFieldSizes } from "../components/useTextFieldSizes";
import pane from "../components/RobotsPage.module.css";
import { readSkillText, skillDraftConflicts } from "./state";
import { SkillSaveConflictDialog } from "./SkillSaveConflictDialog";
import { CommunityIcon } from "../components/CommunityIcon";
import { SkillGroups } from "./SkillGroups";
import { SkillReadOnly } from "./SkillReadOnly";
import { TeachingSkillActions } from "./TeachingSkillActions";
import type { TeachingSkills } from "./useTeachingSkills";
import type { SkillWorkspace } from "./useSkillWorkspace";
import styles from "./SkillEditor.module.css";

export function SkillEditor({
  workspace,
  workspaceSwitch,
  skills,
  onCommunity,
  onTest,
}: {
  workspace: SkillWorkspace;
  workspaceSwitch: ReactNode;
  skills: TeachingSkills;
  onCommunity: () => void;
  onTest: () => Promise<void>;
}) {
  const reorder = useListReorder(async (_scope, move) => {
    await skills.reorder(move);
  });
  const showSaved = useSaveFeedback();
  const textFieldLayout = useTextFieldSizes();
  const { id, items, saved, draft, canEdit, canTry, dirty } = workspace;
  const official = saved?.source === "official";
  const conflicting = !!(
    saved &&
    dirty &&
    draft &&
    skillDraftConflicts(saved, draft)
  );
  const [error, setError] = useState<{ id: string; message: string }>();
  const [discard, setDiscard] = useState<{
    id: string;
    draft: SkillDraft;
    saved: boolean;
  }>();
  const [saveConflict, setSaveConflict] = useState<{
    id: string;
    draft: SkillDraft;
    saved: TeachingSkill;
  }>();
  const [testing, setTesting] = useState(false);
  const testPending = useRef(false);
  const activeEditor = useRef(workspace);
  activeEditor.current = workspace;
  const fileInput = useRef<HTMLInputElement>(null);
  const importTarget = useRef<"instructions" | "template">("instructions");
  const inactive = !!skills.busy;
  const activeError =
    (error?.id === id ? error.message : undefined) || skills.error;

  function select(next: string) {
    setError(undefined);
    workspace.select(next);
  }
  async function requestTest() {
    if (!id || !draft || testPending.current) return;
    testPending.current = true;
    setTesting(true);
    setError(undefined);
    try {
      await onTest();
    } catch (cause) {
      setError({
        id,
        message: cause instanceof Error ? cause.message : "无法打开测试对话。",
      });
    } finally {
      testPending.current = false;
      setTesting(false);
    }
  }
  async function save() {
    if (!id || !draft) return;
    workspace.flush();
    setError(undefined);
    if (conflicting && saved) {
      setSaveConflict({
        id,
        draft: structuredClone(draft),
        saved: structuredClone(saved),
      });
      return;
    }
    try {
      await skills.saveDraft(id, draft);
      showSaved("技能已保存");
    } catch (cause) {
      setError({
        id,
        message:
          cause instanceof Error ? cause.message : "技能保存失败，请重试。",
      });
    }
  }

  return (
    <section className={pane.page} aria-label="技能管理">
      <aside className={pane.roster}>
        <header className={pane.listHeading}>
          <div className={pane.listTitle}>{workspaceSwitch}</div>
          <div className={pane.listActions}>
            <button
              type="button"
              className={pane.addButton}
              aria-label="社区技能库"
              title="社区技能库"
              onClick={onCommunity}
            >
              <CommunityIcon aria-hidden="true" />
            </button>
            <button
              type="button"
              className={pane.addButton}
              aria-label="新建技能"
              title="新建技能"
              disabled={inactive}
              onClick={() => workspace.create()}
            >
              <Plus aria-hidden="true" />
            </button>
          </div>
        </header>
        <div className={pane.list} aria-label="技能列表" data-reorder-scroll>
          <ReorderError reorder={reorder} />
          <SkillGroups
            selectedId={id}
            items={items.map((item) => ({
              ...item,
              source: item.skill?.source ?? ("user" as const),
            }))}
          >
            {(item, count) => (
              <TeachingSkillActions
                key={item.id}
                skill={item.skill}
                entry={item}
                beforeAction={workspace.flush}
                onCopied={(id) => workspace.select(id)}
                skills={skills}
              >
                <div
                  className={listRow.row}
                  data-active={item.id === id}
                  {...(item.skill ? reorder.rowProps(item.id) : {})}
                >
                  {item.skill && count > 1 && (
                    <ReorderGrip
                      name={item.title}
                      reorder={reorder}
                      disabled={inactive}
                    />
                  )}
                  <button
                    type="button"
                    className={pane.robotCard}
                    aria-pressed={item.id === id}
                    onClick={() => select(item.id)}
                  >
                    <span className={listRow.copy}>
                      <span className={listRow.title} title={item.title}>
                        {item.title}
                      </span>
                      {(!item.skill || (item.id === id && dirty)) && (
                        <span className={listRow.meta}>未保存</span>
                      )}
                    </span>
                  </button>
                </div>
              </TeachingSkillActions>
            )}
          </SkillGroups>
        </div>
      </aside>
      <section className={pane.editor} key={id}>
        {id && draft ? (
          <>
            <header className={pane.robotHeading}>
              <div className={pane.headingCopy}>
                <h1 title={draft.title}>
                  {draft.title.trim() || "未命名技能"}
                </h1>
              </div>
              {official ? (
                <span className={styles.readOnlyLabel}>只读</span>
              ) : (
                <ResetTextFieldHeights layout={textFieldLayout} />
              )}
              <button
                type="button"
                className={pane.startChatButton}
                disabled={!canTry || testing}
                title={
                  !canTry ? "请先填写技能名称、技能指令和输出模板。" : undefined
                }
                onClick={() => void requestTest()}
              >
                <FlaskConical aria-hidden="true" />
                测试技能
              </button>
              {official && (
                <button
                  type="button"
                  className={styles.primary}
                  disabled={inactive}
                  onClick={() => workspace.create(saved?.id)}
                >
                  复制后编辑
                </button>
              )}
            </header>
            <div className={styles.form}>
              {official && activeError && (
                <p role="alert" className={styles.hint}>
                  {activeError}
                </p>
              )}
              {official && (
                <p className={styles.hint}>社区技能。可复制后编辑。</p>
              )}
              {conflicting && (
                <p role="status" className={styles.hint}>
                  已保存的技能发生变化。点击保存可选择覆盖或另存为新技能。
                </p>
              )}
              {official ? (
                <SkillReadOnly
                  instructions={draft.instructions}
                  template={draft.template}
                />
              ) : (
                <>
                  <label className={styles.field}>
                    技能名称
                    <input
                      value={draft.title}
                      readOnly={!canEdit || inactive}
                      maxLength={80}
                      onChange={(event) =>
                        workspace.edit({ title: event.target.value })
                      }
                      onBlur={workspace.flush}
                    />
                  </label>
                  <input
                    type="file"
                    accept=".txt,.md"
                    hidden
                    ref={fileInput}
                    onChange={async (event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (!file) return;
                      const target = importTarget.current;
                      try {
                        const text = await readSkillText(file);
                        const current = activeEditor.current;
                        if (
                          current.id !== id ||
                          current.draft?.[target] !== draft[target]
                        ) {
                          setError({
                            id,
                            message: "技能草稿已变化，请重新导入。",
                          });
                          return;
                        }
                        current.edit({ [target]: text });
                      } catch (cause) {
                        setError({
                          id,
                          message:
                            cause instanceof Error
                              ? cause.message
                              : "读取文件失败。",
                        });
                      }
                    }}
                  />
                  <ResizableTextFields
                    layout={textFieldLayout}
                    fields={(
                      [
                        { field: "instructions", label: "技能指令" },
                        { field: "template", label: "输出模板" },
                      ] as const
                    ).map(({ field, label }) => ({
                      id: `skill-${field}`,
                      label,
                      actions: canEdit && (
                        <button
                          type="button"
                          className={styles.import}
                          disabled={inactive}
                          aria-label={`导入${label}`}
                          onClick={() => {
                            importTarget.current = field;
                            fileInput.current?.click();
                          }}
                        >
                          <FileUp aria-hidden="true" /> 导入
                        </button>
                      ),
                      input: {
                        value: draft[field],
                        maxLength: 20000,
                        readOnly: !canEdit || inactive,
                        onChange: (event) =>
                          workspace.edit({ [field]: event.target.value }),
                        onBlur: workspace.flush,
                      },
                    }))}
                  />
                </>
              )}
            </div>
            {canEdit && (
              <EditorSaveBar
                status={activeError || (dirty ? "有未保存的修改" : "")}
                error={!!activeError}
                cancelDisabled={inactive || !dirty}
                saveDisabled={inactive || !dirty || !canTry}
                onCancel={() => {
                  workspace.flush();
                  setDiscard({
                    id,
                    draft: structuredClone(draft),
                    saved: !!saved,
                  });
                }}
                onSave={() => void save()}
              />
            )}
          </>
        ) : (
          <div className={styles.empty}>
            <Sparkles aria-hidden="true" />
            <h2>还没有技能</h2>
            <button
              type="button"
              className={styles.primary}
              onClick={() => workspace.create()}
            >
              新建技能
            </button>
          </div>
        )}
      </section>
      {discard && discard.id === id && (
        <ConfirmDeleteDialog
          title="放弃修改"
          pendingLabel="正在放弃…"
          failureMessage="未能放弃修改，草稿已保留，请重试。"
          description={
            discard.saved
              ? "放弃当前修改，恢复已保存的技能内容？"
              : "放弃当前修改并移除这份未保存的技能？"
          }
          onConfirm={async () => {
            await skills.discardDraft(discard.id, discard.draft);
            setError(undefined);
            if (!discard.saved) workspace.select(null);
          }}
          onClose={() => setDiscard(undefined)}
        />
      )}
      {saveConflict && (
        <SkillSaveConflictDialog
          onChoose={async (copy) => {
            const {
              id: targetId,
              draft: targetDraft,
              saved: targetSaved,
            } = saveConflict;
            if (copy) {
              const nextId = await skills.saveDraftAsNew(targetId, targetDraft);
              workspace.select(nextId);
            } else await skills.saveDraft(targetId, targetDraft, targetSaved);
            setError(undefined);
            showSaved("技能已保存");
          }}
          onClose={() => setSaveConflict(undefined)}
        />
      )}
    </section>
  );
}

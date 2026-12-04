import { useRef, useState } from "react";
import { AlertDialog, Dialog } from "radix-ui";
import { FileUp, Plus, Puzzle } from "lucide-react";
import type { TeachingSkill } from "@solvemate/contracts";
import { useUnsavedForm } from "../refresh/drafts";
import { useSaveFeedback } from "../components/SaveFeedback";
import { PickerDialogHeader } from "../components/ContentPickerDialog";
import { CommunityIcon } from "../components/CommunityIcon";
import { SkillGroups } from "./SkillGroups";
import { SkillReadOnly } from "./SkillReadOnly";
import { TeachingSkillActions } from "./TeachingSkillActions";
import { customSkill, readSkillText, skillTitle } from "./state";
import type { TeachingSkills } from "./useTeachingSkills";
import picker from "../components/ContentPickerDialog.module.css";
import list from "../components/PickerList.module.css";
import row from "../components/ListRow.module.css";
import styles from "./QuestionResearchPanel.module.css";
import { ReorderError, ReorderGrip } from "../components/ReorderGrip";
import { useListReorder } from "../components/useListReorder";

type ImportTarget = "instructions" | "template";

/** 左侧选择技能，右侧同时核对技能指令和输出模板；修改后另存为自定义技能。 */
export function SkillChoiceDialog({
  original: initialOriginal,
  skills,
  onClose,
  onOfficial,
  onUsed,
}: {
  original?: TeachingSkill;
  skills: TeachingSkills;
  onClose: () => void;
  onOfficial?: () => void;
  onUsed?: () => void;
}) {
  const [none, setNone] = useState(!initialOriginal);
  const [original, setOriginal] = useState<TeachingSkill | undefined>(
    initialOriginal,
  );
  const [draft, setDraft] = useState(() => customSkill(initialOriginal));
  const [pending, setPending] = useState<TeachingSkill | "new" | "none" | null>(
    null,
  );
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const importTarget = useRef<ImportTarget>("instructions");
  const changed =
    !original ||
    draft.instructions.content !== original.instructions.content ||
    draft.template.content !== original.template.content;
  const dirty =
    !none &&
    (original
      ? changed
      : !!(
          draft.title ||
          draft.instructions.content ||
          draft.template.content
        ));
  const release = useUnsavedForm("teaching-skill-editor", dirty);
  const feedback = useSaveFeedback();
  const busy = !!skills.busy || importing;
  const reorder = useListReorder(async (_scope, move) => {
    await skills.reorder(move);
  });

  function load(skill?: TeachingSkill, noSkill = false) {
    setNone(noSkill);
    const saved = skill ? structuredClone(skill) : undefined;
    setOriginal(saved);
    setDraft(customSkill(saved));
    setError("");
  }

  function requestLoad(skill?: TeachingSkill) {
    if (!none && original && original.id === skill?.id) return;
    if (dirty) setPending(skill ?? "new");
    else load(skill);
  }

  function close() {
    if (busy) return;
    release();
    onClose();
  }

  function startImport(target: ImportTarget) {
    importTarget.current = target;
    input.current?.click();
  }

  async function confirm() {
    setError("");
    if (none) {
      try {
        await skills.select(null);
        release();
        onClose();
        onUsed?.();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "选择失败，请重试。");
      }
      return;
    }
    if (!draft.instructions.content.trim() || !draft.template.content.trim()) {
      setError("请填写技能指令和输出模板。");
      return;
    }
    if (changed && !draft.title.trim()) {
      setError("请填写技能名称。");
      return;
    }
    try {
      if (changed) await skills.save(draft);
      else await skills.select(original!.id, original);
      release();
      feedback(changed ? "技能已保存并选中" : "技能已选中");
      onClose();
      onUsed?.();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "技能保存失败，请重试。",
      );
    }
  }

  return (
    <>
      <Dialog.Root
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className={picker.overlay} />
          <Dialog.Content
            className={`${picker.picker} ${picker.fixedPicker}`}
            onInteractOutside={(event) => event.preventDefault()}
            onEscapeKeyDown={(event) => {
              if (busy) event.preventDefault();
            }}
          >
            <PickerDialogHeader
              title="技能选择"
              icon={Puzzle}
              closeDisabled={busy}
            />
            <Dialog.Description className={styles.srOnly}>
              从左侧选择技能，在右侧核对或修改技能指令和输出模板。
            </Dialog.Description>
            <div className={`${list.columns} ${styles.skillWorkspace}`}>
              <aside
                className={`${list.pane} ${list.rail}`}
                aria-label="技能列表"
              >
                <header className={list.toolbar}>
                  <span className={list.railHeading}>技能</span>
                  <button
                    className={list.iconAction}
                    type="button"
                    disabled={busy}
                    onClick={() => requestLoad()}
                    aria-label="新建技能"
                    title="新建技能"
                  >
                    <Plus aria-hidden="true" />
                  </button>
                </header>
                <ReorderError reorder={reorder} />
                <div
                  className={`${list.scrollList} ${styles.skillList}`}
                  data-reorder-scroll
                  data-reorder-adaptive
                >
                  <div className={row.row} data-active={none}>
                    <button
                      type="button"
                      className={`${row.control} ${styles.skillSelect}`}
                      aria-pressed={none}
                      disabled={busy}
                      onClick={() => {
                        if (dirty) setPending("none");
                        else load(undefined, true);
                      }}
                    >
                      不使用技能
                    </button>
                  </div>
                  <SkillGroups items={skills.items} selectedId={original?.id}>
                    {(skill, count) => (
                      <TeachingSkillActions
                        key={skill.id}
                        skill={skill}
                        skills={skills}
                        onRenamed={(name) => {
                          if (original?.id === skill.id)
                            setOriginal({ ...original, customTitle: name });
                        }}
                        onDeleted={() => {
                          if (original?.id !== skill.id) return;
                          if (dirty) setOriginal(undefined);
                          else load();
                        }}
                      >
                        <div
                          className={row.row}
                          data-active={original?.id === skill.id}
                          {...reorder.rowProps(skill.id)}
                        >
                          {count > 1 && (
                            <ReorderGrip
                              name={skillTitle(skill)}
                              reorder={reorder}
                              disabled={busy}
                            />
                          )}
                          <button
                            className={`${row.control} ${styles.skillSelect}`}
                            aria-current={
                              original?.id === skill.id ? "true" : undefined
                            }
                            disabled={busy}
                            onClick={() => requestLoad(skill)}
                            title={skillTitle(skill)}
                          >
                            <span className={row.title}>
                              {skillTitle(skill)}
                            </span>
                          </button>
                        </div>
                      </TeachingSkillActions>
                    )}
                  </SkillGroups>
                  {!skills.items.length && (
                    <p className={styles.skillEmpty}>还没有技能</p>
                  )}
                </div>
                {onOfficial && (
                  <div className={list.toolbar}>
                    <button
                      className={list.action}
                      type="button"
                      disabled={busy}
                      onClick={onOfficial}
                      aria-label="社区技能库"
                      title="社区技能库"
                    >
                      <CommunityIcon aria-hidden="true" />
                      <span>社区技能库</span>
                    </button>
                  </div>
                )}
              </aside>
              <div className={styles.skillEditor}>
                {none ? (
                  <p className={styles.skillEmpty}>
                    直接与机器人对话，不附加技能指令。
                  </p>
                ) : original?.source === "official" ? (
                  <>
                    <header className={list.toolbar}>
                      <h3 className={list.heading}>
                        {skillTitle(original)} · 只读
                      </h3>
                      <button
                        type="button"
                        className={list.action}
                        disabled={busy}
                        onClick={() => {
                          setOriginal(undefined);
                          setDraft((value) => ({
                            ...value,
                            title: `${skillTitle(original).slice(0, 76)}（副本）`,
                          }));
                        }}
                      >
                        复制后编辑
                      </button>
                    </header>
                    <SkillReadOnly
                      instructions={original.instructions.content}
                      template={original.template.content}
                    />
                  </>
                ) : (
                  <>
                    <input
                      ref={input}
                      type="file"
                      hidden
                      accept=".md,.txt"
                      aria-label="导入技能内容"
                      onChange={async (event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (!file) return;
                        const target = importTarget.current;
                        setImporting(true);
                        setError("");
                        try {
                          const content = await readSkillText(file);
                          setDraft((current) => ({
                            ...current,
                            [target]: { ...current[target], content },
                          }));
                        } catch (failure) {
                          setError(
                            failure instanceof Error
                              ? failure.message
                              : "文件读取失败。",
                          );
                        } finally {
                          setImporting(false);
                        }
                      }}
                    />
                    <section className={styles.skillSection}>
                      <header className={list.toolbar}>
                        <h3 className={list.heading}>技能指令</h3>
                        <button
                          type="button"
                          className={list.action}
                          aria-label="导入技能指令"
                          title="导入技能指令"
                          disabled={busy}
                          onClick={() => startImport("instructions")}
                        >
                          <FileUp aria-hidden="true" />
                          <span>导入</span>
                        </button>
                      </header>
                      <textarea
                        aria-label="技能指令内容"
                        maxLength={20000}
                        disabled={busy}
                        value={draft.instructions.content}
                        onChange={(event) => {
                          setError("");
                          setDraft({
                            ...draft,
                            instructions: {
                              ...draft.instructions,
                              content: event.target.value,
                            },
                          });
                        }}
                      />
                    </section>
                    <section className={styles.skillSection}>
                      <header className={list.toolbar}>
                        <h3 className={list.heading}>输出模板</h3>
                        <button
                          type="button"
                          className={list.action}
                          aria-label="导入输出模板"
                          title="导入输出模板"
                          disabled={busy}
                          onClick={() => startImport("template")}
                        >
                          <FileUp aria-hidden="true" />
                          <span>导入</span>
                        </button>
                      </header>
                      <textarea
                        aria-label="输出模板内容"
                        maxLength={20000}
                        disabled={busy}
                        value={draft.template.content}
                        onChange={(event) => {
                          setError("");
                          setDraft({
                            ...draft,
                            template: {
                              ...draft.template,
                              content: event.target.value,
                            },
                          });
                        }}
                      />
                    </section>
                    {changed && (
                      <label className={styles.skillName}>
                        {original ? "另存为名称" : "技能名称"}
                        <input
                          maxLength={80}
                          value={draft.title}
                          disabled={busy}
                          placeholder="填写技能名称"
                          onChange={(event) => {
                            setError("");
                            setDraft({ ...draft, title: event.target.value });
                          }}
                        />
                      </label>
                    )}
                  </>
                )}
                {error && (
                  <p className={styles.error} role="alert">
                    {error}
                  </p>
                )}
              </div>
            </div>
            <footer className={`${styles.formActions} ${styles.editorFooter}`}>
              <button disabled={busy} onClick={close}>
                取消
              </button>
              <button
                type="submit"
                disabled={busy}
                onClick={() => void confirm()}
              >
                {skills.busy
                  ? "正在保存…"
                  : none
                    ? "不使用技能"
                    : changed
                      ? "保存并使用"
                      : "使用技能"}
              </button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <AlertDialog.Root
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={styles.overlayTop} />
          <AlertDialog.Content className={styles.confirmTop}>
            <AlertDialog.Title>放弃当前修改？</AlertDialog.Title>
            <AlertDialog.Description>
              切换技能后，当前修改不会保留。
            </AlertDialog.Description>
            <div className={styles.formActions}>
              <AlertDialog.Cancel>取消</AlertDialog.Cancel>
              <AlertDialog.Action
                onClick={() => {
                  const target = pending;
                  setPending(null);
                  load(
                    typeof target === "string"
                      ? undefined
                      : (target ?? undefined),
                    target === "none",
                  );
                }}
              >
                继续切换
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  );
}

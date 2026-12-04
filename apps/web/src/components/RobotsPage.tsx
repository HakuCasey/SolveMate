import type { ReactNode } from "react";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { useEditValue } from "../refresh/useEditRevision";
import {
  useId,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Bot,
  Copy,
  FileDown,
  FileUp,
  GraduationCap,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { ContextMenu, Tabs } from "radix-ui";
import { AiSelectionFields } from "./AiSelectionFields";
import { useSaveFeedback } from "./SaveFeedback";
import { EditorSaveBar } from "./EditorSaveBar";
import type { AiSettings } from "../ai/local-api";
import {
  isRobotAiModified,
  robotAiError,
  resolveRobotAi,
} from "../ai/robot-config";
import { maxRobots, type Robot } from "@solvemate/contracts";
import {
  createRobot,
  newRobotName,
  robotNameError,
  duplicateRobotNameMessage,
  robotLimitMessage,
  isRobotModified,
  restoreRobotDefaults,
} from "../state/robots";
import { DataRequestError } from "../refresh/errors";
import { ExportDialog } from "./ExportDialog";
import {
  maxRobotImportBytes,
  parseRobotConfiguration,
  robotConfigurationBlob,
} from "../state/robot-transfer";
import paneHeader from "../components/PaneHeader.module.css";
import listRow from "./ListRow.module.css";
import {
  ResizableTextFields,
  ResetTextFieldHeights,
} from "./ResizableTextFields";
import { useTextFieldSizes } from "./useTextFieldSizes";
import styles from "./RobotsPage.module.css";
import { useListReorder } from "./useListReorder";
import { ReorderError, ReorderGrip } from "./ReorderGrip";
import type { EntryMove } from "../state/entry-order";

interface RobotsPageProps {
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  workspaceSwitch: ReactNode;
  robots: Robot[];
  defaultRobotId: string | null;
  onChange: (
    robots: Robot[],
    defaultRobotId: string | null,
  ) => Promise<Robot[]>;
  onReorder: (move: EntryMove) => Promise<void>;
  onUse: (robot: Robot) => Promise<void>;
  onImport: (robot: Robot) => Promise<Robot>;
  disabled?: boolean;
  aiSettings: AiSettings | null;
  drafts: Record<string, Robot>;
  onDraftsChange: Dispatch<SetStateAction<Record<string, Robot>>>;
}

const skills: { value: Robot["skills"][number]; label: string }[] = [
  { value: "textbooks", label: "教材阅读" },
  { value: "notes", label: "笔记讨论" },
];

function RobotAvatar({
  icon,
  className,
}: {
  icon: Robot["icon"];
  className?: string;
}) {
  const Icon =
    icon === "graduation-cap"
      ? GraduationCap
      : icon === "sparkles"
        ? Sparkles
        : Bot;
  return <Icon className={className} aria-hidden="true" />;
}

export function RobotsPage({
  selectedId,
  onSelect: setSelectedId,
  workspaceSwitch,
  robots,
  defaultRobotId,
  onChange,
  onReorder,
  onUse,
  onImport,
  disabled = false,
  aiSettings,
  drafts,
  onDraftsChange: setDrafts,
}: RobotsPageProps) {
  const showSaved = useSaveFeedback();
  const atRobotLimit = robots.length >= maxRobots;
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [deletingRobot, setDeletingRobot] = useState<Robot | null>(null);
  const [exportedRobot, setExportedRobot] = useState<Robot | null>(null);
  const importInput = useRef<HTMLInputElement>(null),
    importPending = useRef(false);
  disabled ||= saving || importing;
  const [invalidField, setInvalidField] = useState<
    "name" | "duplicate-name" | "prompt" | "model" | null
  >(null);
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(
    null,
  );
  const [tab, setTab] = useState("persona");
  const nameInput = useRef<HTMLInputElement>(null);
  const nameErrorId = useId();
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const promptId = useId();
  const textFieldLayout = useTextFieldSizes();

  const selected =
    robots.find((robot) => robot.id === selectedId) ??
    (selectedId ? drafts[selectedId] : undefined) ??
    robots[0];
  const removed =
    !!selected && !robots.some((robot) => robot.id === selected.id);
  const draft = selected ? (drafts[selected.id] ?? selected) : undefined;
  const reorder = useListReorder((_scope, move) => {
    if (selected && selectedId !== selected.id) setSelectedId(selected.id);
    return onReorder(move);
  });
  const checkRevision = useEditValue(
    draft?.revision,
    removed ? undefined : selected?.revision,
    selected?.id,
  );

  const hasChanges =
    removed || (!!selected && isRobotModified(selected, draft));

  function setDraft(next: Robot, original = selected) {
    if (!original) return;
    setDrafts((previous) => {
      const remaining = { ...previous };
      // 输入改回原值时也移除草稿，避免列表留下错误的未保存提示。
      if (isRobotModified(original, next)) remaining[original.id] = next;
      else delete remaining[original.id];
      return remaining;
    });
    setInvalidField(null);
    setStatus("");
  }

  function cancelChanges() {
    if (!selected) return;
    checkRevision.accept(selected.revision);
    setDrafts((previous) => {
      const remaining = { ...previous };
      delete remaining[selected.id];
      return remaining;
    });
    setInvalidField(null);
    setStatus("已取消修改。");
  }

  function restoreDefaults(robot: Robot) {
    const defaults = restoreRobotDefaults(robot);
    if (selected?.id === robot.id) checkRevision.accept(robot.revision);
    setDraft(defaults, robot);
    setSelectedId(robot.id);
    setTab("persona");
    setStatus(
      isRobotModified(robot, defaults)
        ? "已载入默认配置，保存后生效。"
        : "当前已是默认配置。",
    );
  }

  function updateDraft<K extends keyof Robot>(field: K, value: Robot[K]) {
    if (!draft) return;
    setDraft({ ...draft, [field]: value });
  }

  async function importFile(file: File) {
    if (importPending.current) return;
    if (atRobotLimit) {
      setImportError(robotLimitMessage);
      return;
    }
    importPending.current = true;
    setImporting(true);
    setImportError("");
    try {
      if (file.size > maxRobotImportBytes)
        throw new Error("配置文件不能超过 1 MB。");
      const robot = await onImport(parseRobotConfiguration(await file.text()));
      setSelectedId(robot.id);
      setTab("persona");
      setInvalidField(null);
      setStatus("");
      showSaved("配置已导入");
    } catch (error) {
      setImportError(
        error instanceof Error ? error.message : "导入失败，请重试。",
      );
    } finally {
      importPending.current = false;
      setImporting(false);
    }
  }

  async function createAndSelectRobot(robot: Robot, message: string) {
    // 创建提交与表单归属切换是同一操作，完成前不允许编辑旧对象。
    setSaving(true);
    setStatus("正在保存机器人…");
    try {
      await onChange([...robots, robot], defaultRobotId ?? robot.id);
      setSelectedId(robot.id);
      setTab("persona");
      setInvalidField(null);
      setStatus(message);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  }

  async function addRobot() {
    if (atRobotLimit) {
      setImportError(robotLimitMessage);
      return;
    }
    await createAndSelectRobot(
      { ...createRobot(), name: newRobotName(robots) },
      "已新建，可以编辑配置。",
    );
  }

  async function saveRobot(): Promise<Robot | null> {
    if (!draft || !selected || removed) return null;
    const next = {
      ...draft,
      name: draft.name.trim(),
      prompt: draft.prompt.trim(),

      skills: [...draft.skills],
    };
    const nameError = robotNameError(robots, next);
    if (nameError || !next.prompt) {
      const field = nameError
        ? nameError === duplicateRobotNameMessage
          ? "duplicate-name"
          : "name"
        : "prompt";
      setInvalidField(field);
      setTab("persona");
      setStatus(
        field === "duplicate-name" ? "" : nameError || "请填写角色指令。",
      );
      if (nameError) nameInput.current?.focus();
      else promptInput.current?.focus();
      return null;
    }
    const error =
      selected && isRobotAiModified(selected, next.aiDefaults)
        ? robotAiError(next.aiDefaults, aiSettings)
        : "";
    if (error) {
      setInvalidField("model");
      setTab("model");
      setStatus(error);
      return null;
    }
    setSaving(true);
    let saved: Robot;
    try {
      checkRevision();
      next.revision = selected.revision;
      const savedRobots = await onChange(
        robots.map((robot) => (robot.id === next.id ? next : robot)),
        defaultRobotId,
      );
      const applied = savedRobots.find((robot) => robot.id === next.id);
      if (!applied) throw new Error("保存后找不到该机器人。");
      saved = applied;
      checkRevision.accept(saved.revision);
    } catch (error) {
      if (
        error instanceof DataRequestError &&
        error.code === "robot_name_duplicate"
      ) {
        setInvalidField("duplicate-name");
        setTab("persona");
        setStatus("");
        nameInput.current?.focus();
      } else {
        setStatus(error instanceof Error ? error.message : "保存配置失败。");
        setInvalidField("model");
      }
      return null;
    } finally {
      setSaving(false);
    }
    setDrafts((previous) => {
      const remaining = { ...previous };
      delete remaining[next.id];
      return remaining;
    });
    setInvalidField(null);
    setStatus("配置已更新。");
    showSaved();
    return saved;
  }

  async function copyRobot(robot: Robot) {
    if (atRobotLimit) {
      setImportError(robotLimitMessage);
      return;
    }
    const base = robot.name.slice(0, 16);
    let name = `${base}（副本）`;
    let number = 2;
    while (robots.some((item) => item.name.trim() === name))
      name = `${base}（副本 ${number++}）`;
    const copy = {
      ...robot,
      id: crypto.randomUUID(),
      revision: 1,
      name,
      skills: [...robot.skills],
    };
    await createAndSelectRobot(copy, `已复制“${robot.name}”的已保存配置。`);
  }

  async function deleteRobot(robot: Robot) {
    const remaining = robots.filter((item) => item.id !== robot.id);
    const nextDefault =
      defaultRobotId === robot.id ? (remaining[0]?.id ?? null) : defaultRobotId;
    await onChange(remaining, nextDefault);
    if (selected?.id === robot.id) {
      const index = robots.findIndex((item) => item.id === robot.id);
      setSelectedId((remaining[index] ?? remaining[index - 1])?.id ?? null);
      setInvalidField(null);
    }
    setDrafts((previous) => {
      const retained = { ...previous };
      delete retained[robot.id];
      return retained;
    });
    setStatus(`已删除“${robot.name}”，已有聊天记录仍然保留。`);
  }

  return (
    <section
      className={styles.page}
      aria-label="机器人配置"
      ref={setPortalContainer}
    >
      {deletingRobot && (
        <ConfirmDeleteDialog
          title="删除机器人"
          description={`删除“${deletingRobot.name}”？已有对话保留。`}
          onConfirm={() => deleteRobot(deletingRobot)}
          onClose={() => setDeletingRobot(null)}
        />
      )}
      {exportedRobot && (
        <ExportDialog
          title="机器人导出"
          name={exportedRobot.name}
          icon={Bot}
          extension="json"
          description={`${exportedRobot.name} · 已保存的配置`}
          generate={async () => robotConfigurationBlob(exportedRobot)}
          onClose={() => setExportedRobot(null)}
        />
      )}
      <aside className={styles.roster}>
        <header className={styles.listHeading}>
          <div className={styles.listTitle}>{workspaceSwitch}</div>
          <div className={styles.listActions}>
            <input
              ref={importInput}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void importFile(file);
              }}
            />
            <button
              type="button"
              className={styles.addButton}
              aria-label="导入机器人配置"
              title={atRobotLimit ? robotLimitMessage : "导入配置"}
              disabled={disabled || atRobotLimit}
              onClick={() => importInput.current?.click()}
            >
              <FileUp aria-hidden="true" />
            </button>
            <button
              type="button"
              className={styles.addButton}
              aria-label="新建机器人"
              title={atRobotLimit ? robotLimitMessage : "新建机器人"}
              onClick={addRobot}
              disabled={disabled || atRobotLimit}
            >
              <Plus aria-hidden="true" />
            </button>
          </div>
        </header>
        {importing && (
          <p className={styles.importFeedback} role="status">
            正在导入配置…
          </p>
        )}
        {importError && (
          <p className={styles.importError} role="alert">
            {importError}
          </p>
        )}
        <div
          className={styles.list}
          aria-label="机器人列表"
          data-reorder-scroll
        >
          <ReorderError reorder={reorder} />
          {robots.map((robot) => {
            const modelLabel = aiSettings?.enabled
              ? resolveRobotAi(robot, aiSettings).label
              : "AI 未配置";
            return (
              <ContextMenu.Root key={robot.id}>
                <div
                  className={listRow.row}
                  data-active={robot.id === selected?.id}
                  {...reorder.rowProps(robot.id)}
                >
                  {robots.length > 1 && (
                    <ReorderGrip
                      name={robot.name}
                      reorder={reorder}
                      disabled={disabled}
                    />
                  )}
                  <ContextMenu.Trigger asChild disabled={disabled}>
                    <button
                      type="button"
                      className={styles.robotCard}
                      aria-label={robot.name}
                      aria-pressed={robot.id === selected?.id}
                      disabled={disabled}
                      onClick={() => {
                        // 草稿按机器人分别保留，切换条目或配置页签不会丢失未保存的输入。
                        setSelectedId(robot.id);
                        setInvalidField(null);
                        setStatus("");
                      }}
                    >
                      <RobotAvatar icon={robot.icon} />
                      <span className={listRow.copy}>
                        <span className={styles.cardName}>
                          <span className={listRow.title} title={robot.name}>
                            {robot.name}
                          </span>
                          {robot.id === defaultRobotId && (
                            <span className={styles.defaultBadge}>默认</span>
                          )}
                          {isRobotModified(robot, drafts[robot.id]) && (
                            <span
                              className={styles.draftHint}
                              role="img"
                              aria-label="有未保存的修改"
                              title="有未保存的修改"
                            />
                          )}
                        </span>
                        <span className={listRow.meta} title={modelLabel}>
                          {modelLabel}
                        </span>
                      </span>
                    </button>
                  </ContextMenu.Trigger>
                </div>
                <ContextMenu.Portal container={portalContainer}>
                  <ContextMenu.Content
                    className={styles.contextMenu}
                    collisionPadding={12}
                    aria-label={`${robot.name}的操作`}
                  >
                    <ContextMenu.Item
                      className={styles.menuItem}
                      disabled={disabled || robot.id === defaultRobotId}
                      onSelect={async () => {
                        try {
                          await onChange(robots, robot.id);
                        } catch (error) {
                          setStatus(String(error));
                          return;
                        }
                        setStatus(
                          `已将“${robot.name}”设为默认，新对话将使用它。`,
                        );
                      }}
                    >
                      <Star aria-hidden="true" />
                      设为默认
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      className={styles.menuItem}
                      disabled={disabled || atRobotLimit}
                      title={atRobotLimit ? robotLimitMessage : undefined}
                      onSelect={() => copyRobot(robot)}
                    >
                      <Copy aria-hidden="true" />
                      复制
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      className={styles.menuItem}
                      disabled={disabled}
                      onSelect={() => setExportedRobot(structuredClone(robot))}
                    >
                      <FileDown aria-hidden="true" />
                      导出配置
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      className={styles.menuItem}
                      disabled={disabled}
                      onSelect={() => restoreDefaults(robot)}
                    >
                      <RotateCcw aria-hidden="true" />
                      恢复默认配置
                    </ContextMenu.Item>
                    <ContextMenu.Separator className={styles.menuSeparator} />
                    <ContextMenu.Item
                      className={`${styles.menuItem} ${styles.deleteItem}`}
                      disabled={disabled}
                      onSelect={() => setDeletingRobot(robot)}
                    >
                      <Trash2 aria-hidden="true" />
                      删除
                    </ContextMenu.Item>
                  </ContextMenu.Content>
                </ContextMenu.Portal>
              </ContextMenu.Root>
            );
          })}
        </div>
      </aside>

      {draft ? (
        <div className={styles.editor}>
          <header className={styles.robotHeading}>
            <RobotAvatar icon={draft.icon} className={paneHeader.titleIcon} />
            <div className={styles.headingCopy}>
              <h1 title={draft.name || undefined}>
                {draft.name || "未命名机器人"}
              </h1>
            </div>
            {tab === "persona" && (
              <ResetTextFieldHeights layout={textFieldLayout} />
            )}
            <button
              type="button"
              className={styles.startChatButton}
              disabled={disabled || removed}
              title="保存当前配置并新建对话"
              onClick={async () => {
                const saved = await saveRobot();
                // 同时传递保存后的配置，父页面可以在一次更新中创建对应会话。
                if (saved)
                  try {
                    await onUse(saved);
                  } catch (error) {
                    setStatus(String(error));
                  }
              }}
            >
              <MessageSquarePlus aria-hidden="true" />
              开始对话
            </button>
          </header>
          <Tabs.Root
            className={styles.tabsRoot}
            value={tab}
            onValueChange={setTab}
          >
            <Tabs.List className={styles.tabs} aria-label="机器人配置分类">
              <Tabs.Trigger
                type="button"
                className={styles.tab}
                value="persona"
              >
                角色设定
              </Tabs.Trigger>
              <Tabs.Trigger type="button" className={styles.tab} value="model">
                AI 选择
              </Tabs.Trigger>
              <Tabs.Trigger type="button" className={styles.tab} value="memory">
                记忆与能力
              </Tabs.Trigger>
            </Tabs.List>
            <div className={styles.fields}>
              <fieldset className={styles.fieldset} disabled={disabled}>
                <Tabs.Content
                  value="persona"
                  className={`${styles.panel} ${styles.personaPanel}`}
                >
                  <label className={styles.field}>
                    <span className={styles.nameLabel}>
                      名称
                      {invalidField === "duplicate-name" && (
                        <small
                          id={nameErrorId}
                          className={styles.nameError}
                          role="alert"
                        >
                          {duplicateRobotNameMessage}
                        </small>
                      )}
                    </span>
                    <input
                      ref={nameInput}
                      aria-label="名称"
                      value={draft.name}
                      maxLength={24}
                      aria-invalid={
                        invalidField === "name" ||
                        invalidField === "duplicate-name"
                      }
                      aria-describedby={
                        invalidField === "duplicate-name"
                          ? nameErrorId
                          : undefined
                      }
                      onChange={(event) =>
                        updateDraft("name", event.target.value)
                      }
                    />
                  </label>
                  <ResizableTextFields
                    layout={textFieldLayout}
                    fields={[
                      {
                        id: promptId,
                        label: "角色指令",
                        input: {
                          ref: promptInput,
                          value: draft.prompt,
                          maxLength: 1600,
                          "aria-invalid": invalidField === "prompt",
                          onChange: (event) =>
                            updateDraft("prompt", event.target.value),
                        },
                      },
                    ]}
                  />
                  <p className={styles.hint}>
                    定义机器人的角色、职责，以及回答时需要遵守的要求。也可以写明回复模板，让它按固定格式回答。
                  </p>
                </Tabs.Content>
                <Tabs.Content value="model" className={styles.panel}>
                  <AiSelectionFields
                    config={draft.aiDefaults}
                    settings={aiSettings}
                    disabled={disabled}
                    onChange={(config) =>
                      setDraft({ ...draft, aiDefaults: config })
                    }
                  />
                </Tabs.Content>
                <Tabs.Content value="memory" className={styles.panel}>
                  <p className={styles.hint}>记忆与能力选项目前仅保存配置。</p>
                  <h3 className={styles.sectionTitle}>记忆</h3>
                  <label className={styles.checkField}>
                    <input
                      type="checkbox"
                      checked={draft.memoryEnabled}
                      onChange={(event) =>
                        updateDraft("memoryEnabled", event.target.checked)
                      }
                    />
                    <span>
                      独立学习记忆
                      <small>每个机器人分别保留学习偏好和讨论要点。</small>
                    </span>
                  </label>
                  <label className={styles.checkField}>
                    <input
                      type="checkbox"
                      checked={draft.courseMemory}
                      onChange={(event) =>
                        updateDraft("courseMemory", event.target.checked)
                      }
                    />
                    <span>
                      参考课程记忆
                      <small>使用当前学科的知识要点和讨论主题。</small>
                    </span>
                  </label>
                  <h3 className={styles.sectionTitle}>能力</h3>
                  {skills.map(({ value, label }) => (
                    <label className={styles.checkField} key={value}>
                      <input
                        type="checkbox"
                        checked={draft.skills.includes(value)}
                        onChange={(event) =>
                          updateDraft(
                            "skills",
                            event.target.checked
                              ? [...draft.skills, value]
                              : draft.skills.filter((skill) => skill !== value),
                          )
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </Tabs.Content>
              </fieldset>
            </div>
          </Tabs.Root>
          <EditorSaveBar
            status={
              removed
                ? "机器人已删除，请先复制当前输入，再选择其他机器人。"
                : status || (hasChanges ? "有未保存的修改" : "")
            }
            error={!!invalidField}
            cancelDisabled={disabled || !hasChanges}
            saveDisabled={disabled || removed || !hasChanges}
            saveLabel={saving ? "保存中…" : undefined}
            onCancel={cancelChanges}
            onSave={() => void saveRobot()}
          />
        </div>
      ) : (
        <div className={styles.empty}>
          <h2>还没有机器人</h2>
          <button
            type="button"
            className={styles.primaryButton}
            disabled={disabled}
            onClick={addRobot}
          >
            新建机器人
          </button>
          <p className={styles.emptyStatus} role="status">
            {status}
          </p>
        </div>
      )}
    </section>
  );
}

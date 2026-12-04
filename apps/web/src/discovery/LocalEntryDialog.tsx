import { useUnsavedForm } from "../refresh/drafts";
import { useState } from "react";
import { AlertDialog } from "radix-ui";
import { Plus } from "lucide-react";
import { SettingsDialog } from "../components/SettingsDialog";
import {
  localCategories,
  type LocalCategory,
  type LocalEntry,
  type LocalFields,
} from "./local-entries";
import styles from "./LocalEntryDialog.module.css";
import confirm from "../components/ConversationSwitchDialog.module.css";

export interface EntryEdit {
  id: string;
  storeId: string;
  category: LocalCategory;
  original?: LocalEntry;
  copy?: LocalEntry;
}
function inputTime(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
export function LocalEntryDialog({
  edit,
  onSave,
  onClose,
}: {
  edit: EntryEdit;
  onSave: (fields: LocalFields) => Promise<unknown>;
  onClose: () => void;
}) {
  const source = edit.original ?? edit.copy;
  const initial = {
    title: source ? `${source.title}${edit.copy ? " 副本" : ""}` : "",
    publisher: source?.publisher ?? "",
    url: source?.url ?? "",
    description: source?.description ?? "",
    tags: source?.tags.join("，") ?? "",
    registrationDeadline: inputTime(source?.registrationDeadline ?? null),
    startsAt: inputTime(source?.startsAt ?? null),
    endsAt: inputTime(source?.endsAt ?? null),
  };
  const [draft, setDraft] = useState(initial);
  const [active, setActive] = useState("基本信息");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const changed = JSON.stringify(draft) !== JSON.stringify(initial);
  useUnsavedForm("discovery-entry", changed || busy);
  const competition = edit.category === "competitions";
  const title = `${edit.original ? "编辑" : "新建"}${localCategories[edit.category]}`;
  const close = () => {
    if (busy) return;
    if (changed) setDiscarding(true);
    else onClose();
  };
  const change = (key: keyof typeof draft, value: string) => {
    setDraft({ ...draft, [key]: value });
    setError("");
  };
  async function save() {
    let fields: LocalFields;
    try {
      if (!draft.title.trim()) throw new Error("请填写名称。");
      let url: URL;
      try {
        url = new URL(draft.url.trim());
      } catch {
        throw new Error("请填写完整的 HTTP 或 HTTPS 链接。");
      }
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        /\s/.test(draft.url.trim())
      )
        throw new Error("请填写有效的 HTTP 或 HTTPS 链接。");
      const tags = [
        ...new Set(
          draft.tags
            .split(/[,，]/)
            .map((t) => t.trim())
            .filter(Boolean),
        ),
      ];
      if (tags.length > 8 || tags.some((t) => t.length > 160))
        throw new Error("最多填写 8 个标签，每个标签不超过 160 字。");
      const date = (value: string) =>
        value ? new Date(value).toISOString() : null;
      fields = {
        category: edit.category,
        title: draft.title.trim(),
        url: draft.url.trim(),
        publisher: draft.publisher.trim(),
        description: draft.description.trim(),
        tags,
        registrationDeadline: date(draft.registrationDeadline),
        startsAt: date(draft.startsAt),
        endsAt: date(draft.endsAt),
      };
      if (fields.startsAt && fields.endsAt && fields.startsAt > fields.endsAt)
        throw new Error("结束时间不能早于开始时间。");
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "请检查填写的内容。",
      );
      return;
    }
    setBusy(true);
    try {
      await onSave(fields);
      onClose();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "保存失败，请重试。",
      );
    } finally {
      setBusy(false);
    }
  }
  const field = (
    key: keyof typeof draft,
    label: string,
    type = "text",
    required = false,
  ) => (
    <label className={styles.field}>
      <span>
        {label}
        {required ? " *" : ""}
      </span>
      <input
        aria-label={label}
        type={type}
        value={draft[key]}
        disabled={busy}
        maxLength={key === "url" ? 2048 : key === "tags" ? 1300 : 160}
        onChange={(e) => change(key, e.target.value)}
      />
    </label>
  );
  return (
    <>
      <SettingsDialog
        title={title}
        icon={Plus}
        tabs={["基本信息", "标签"]}
        active={active}
        onSelect={setActive}
        onClose={close}
        busy={busy}
      >
        <div className={styles.editor}>
          <div className={styles.fields} hidden={active !== "基本信息"}>
            {field("title", "名称", "text", true)}
            {field("url", "链接", "url", true)}
            {edit.category !== "research" &&
              field("publisher", competition ? "组织单位" : "作者")}
            {competition ? (
              <>
                {field("registrationDeadline", "报名截止", "datetime-local")}
                {field("startsAt", "比赛开始", "datetime-local")}
                {field("endsAt", "比赛结束", "datetime-local")}
              </>
            ) : (
              <label className={styles.field}>
                <span>简述</span>
                <textarea
                  aria-label="简述"
                  value={draft.description}
                  disabled={busy}
                  maxLength={500}
                  onChange={(e) => change("description", e.target.value)}
                />
              </label>
            )}
          </div>
          <div className={styles.fields} hidden={active !== "标签"}>
            {field("tags", "标签")}
            <p className={styles.hint}>多个标签用逗号分隔，最多 8 个。</p>
            {competition && (
              <div className={styles.suggestions}>
                {[
                  "哲学",
                  "经济学",
                  "法学",
                  "教育学",
                  "文学",
                  "历史学",
                  "理学",
                  "工学",
                  "农学",
                  "医学",
                  "管理学",
                  "艺术学",
                  "交叉学科",
                ].map((tag) => (
                  <button
                    key={tag}
                    disabled={busy}
                    onClick={() =>
                      change(
                        "tags",
                        [
                          ...new Set([
                            ...draft.tags
                              .split(/[,，]/)
                              .map((t) => t.trim())
                              .filter(Boolean),
                            tag,
                          ]),
                        ].join("，"),
                      )
                    }
                  >
                    {tag}
                  </button>
                ))}
              </div>
            )}
          </div>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <footer className={styles.footer}>
            <button disabled={busy} onClick={close}>
              取消
            </button>
            <button disabled={busy} onClick={() => void save()}>
              {busy ? "正在保存…" : "保存"}
            </button>
          </footer>
        </div>
      </SettingsDialog>
      <AlertDialog.Root open={discarding} onOpenChange={setDiscarding}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={confirm.overlay} />
          <AlertDialog.Content className={confirm.dialog}>
            <AlertDialog.Title>放弃修改？</AlertDialog.Title>
            <AlertDialog.Description>
              尚未保存的内容将被丢弃。
            </AlertDialog.Description>
            <div className={confirm.actions}>
              <AlertDialog.Cancel>继续编辑</AlertDialog.Cancel>
              <AlertDialog.Action onClick={onClose}>
                放弃修改
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  );
}

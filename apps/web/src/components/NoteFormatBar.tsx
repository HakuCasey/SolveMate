import {
  Bold,
  CodeXml,
  Italic,
  List,
  ListOrdered,
  Sigma,
  Table2,
  TextQuote,
} from "lucide-react";
import type { NoteFormat } from "./note-format";
import styles from "./NoteReader.module.css";

const groups = [
  [
    { format: "quote", label: "引用", icon: TextQuote },
    { format: "bold", label: "粗体", icon: Bold },
    { format: "italic", label: "斜体", icon: Italic },
    { format: "code", label: "行内代码", icon: CodeXml },
  ],
  [
    { format: "bullet", label: "无序列表", icon: List },
    { format: "ordered", label: "有序列表", icon: ListOrdered },
    { format: "table", label: "表格", icon: Table2 },
    { format: "formula", label: "公式", icon: Sigma },
  ],
] as const;

export function NoteFormatBar({
  apply,
  disabled,
}: {
  apply: (format: NoteFormat) => void;
  disabled: boolean;
}) {
  return (
    <div className={styles.formatBar} role="group" aria-label="笔记格式">
      <select
        aria-label="段落样式"
        value=""
        disabled={disabled}
        onMouseDown={(event) => event.stopPropagation()}
        onChange={(event) => apply(event.target.value as NoteFormat)}
      >
        <option value="" disabled>
          正文
        </option>
        <option value="paragraph">普通段落</option>
        <option value="h1">一级标题</option>
        <option value="h2">二级标题</option>
        <option value="h3">三级标题</option>
      </select>
      {groups.map((group) => (
        <div key={group[0].format} className={styles.formatGroup}>
          {group.map(({ format, label, icon: Icon }) => (
            <button
              type="button"
              key={format}
              aria-label={label}
              title={label}
              disabled={disabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => apply(format)}
            >
              <Icon aria-hidden="true" />
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

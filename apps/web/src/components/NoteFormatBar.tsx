import {
  Bold,
  CodeXml,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  Sigma,
  Table2,
  TextQuote,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type { NoteFormat } from "./note-format";
import menuStyles from "./NoteManagement.module.css";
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
  ],
] as const;

export function NoteFormatBar({
  apply,
  disabled,
  insertImage,
}: {
  apply: (format: NoteFormat) => void;
  disabled: boolean;
  insertImage: () => void;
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
      <div className={styles.formatGroup}>
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger asChild disabled={disabled}>
            <button type="button" aria-label="公式" title="公式">
              <Sigma aria-hidden="true" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className={menuStyles.menu}
              align="start"
              sideOffset={4}
              onCloseAutoFocus={(event) => event.preventDefault()}
            >
              <DropdownMenu.Item
                className={menuStyles.menuItem}
                onSelect={() => apply("inline-formula")}
              >
                行内公式
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={menuStyles.menuItem}
                onSelect={() => apply("formula")}
              >
                独立公式
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <button
          type="button"
          aria-label="插入图片"
          title="插入图片"
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
          onClick={insertImage}
        >
          <ImagePlus aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

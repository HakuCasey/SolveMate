import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  defaultHighlightStyle,
  syntaxHighlighting,
} from "@codemirror/language";
import {
  BlockquotePlugin,
  BoldPlugin,
  CodePlugin,
  H1Plugin,
  H2Plugin,
  H3Plugin,
  H4Plugin,
  H5Plugin,
  H6Plugin,
  HorizontalRulePlugin,
  ItalicPlugin,
  StrikethroughPlugin,
} from "@platejs/basic-nodes/react";
import { BlockquoteRules, HeadingRules } from "@platejs/basic-nodes";
import { CodeBlockPlugin, CodeLinePlugin } from "@platejs/code-block/react";
import { LinkPlugin } from "@platejs/link/react";
import {
  BulletedListRules,
  ListStyleType,
  OrderedListRules,
  toggleList,
} from "@platejs/list";
import { ListPlugin } from "@platejs/list/react";
import {
  EquationPlugin,
  InlineEquationPlugin,
  useEquationElement,
} from "@platejs/math/react";
import { MathRules } from "@platejs/math";
import { insertTable } from "@platejs/table";
import {
  TableCellHeaderPlugin,
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from "@platejs/table/react";
import { MarkdownPlugin } from "@platejs/markdown";
import { Check } from "lucide-react";
import {
  ElementApi,
  KEYS,
  PathApi,
  TextApi,
  type EditorSelection,
  type InsertTextInputRule,
  type SlateEditor,
  type TElement,
  type TEquationElement,
} from "platejs";
import {
  ParagraphPlugin,
  Plate,
  PlateContent,
  PlateElement,
  PlateLeaf,
  createPlatePlugin,
  useEditorReadOnly,
  useEditorRef,
  usePlateEditor,
  type PlateElementProps,
  type PlateLeafProps,
} from "platejs/react";
import { normalizeMathDelimiters } from "../reading/normalize-math";
import {
  formatNoteSource,
  type NoteFormat,
  type NoteMode,
} from "./note-format";
import { noteMarkdownPlugin, sameMarkdownContent } from "./note-markdown";
import { noteImageParagraph } from "./note-editor-images";
import { NoteEditorImage } from "./NoteEditorImage";
import { noteContinuationPlugin } from "./note-editor-continuation";
import { restoreNoteFocus } from "./note-editor-focus";
import { noteImageMarkdown, type NoteImageReference } from "./note-images";
import { observeFormulas } from "./formula-layout";
import "./formula-layout.css";
import bodyStyles from "./Markdown.module.css";
import styles from "./NoteReader.module.css";

function element(tag: keyof HTMLElementTagNameMap) {
  return function NoteElement(props: PlateElementProps) {
    return <PlateElement {...props} as={tag} />;
  };
}
function leaf(tag: keyof HTMLElementTagNameMap) {
  return function NoteLeaf(props: PlateLeafProps) {
    return <PlateLeaf {...props} as={tag} />;
  };
}

function Table(props: PlateElementProps) {
  return (
    <PlateElement {...props} as="table">
      <tbody>{props.children}</tbody>
    </PlateElement>
  );
}
function Rule(props: PlateElementProps) {
  return (
    <PlateElement {...props}>
      <hr contentEditable={false} />
      {props.children}
    </PlateElement>
  );
}

const noteImagePlugin = createPlatePlugin({
  key: KEYS.img,
  node: { isElement: true, isInline: true, isVoid: true },
}).withComponent(NoteEditorImage);

function pointAfterBlock(editor: SlateEditor, path: number[]) {
  return editor.api.start(PathApi.next(path)) ?? editor.api.after(path);
}

function isNoteInlineObject(node: unknown): node is TElement {
  return (
    ElementApi.isElement(node) &&
    (node.type === KEYS.inlineEquation || node.type === KEYS.img)
  );
}

function pointBesideInlineObject(
  editor: SlateEditor,
  path: number[],
  before: boolean,
) {
  const sibling = before ? PathApi.previous(path) : PathApi.next(path);
  if (!sibling) return;
  const text = editor.api.node(sibling)?.[0];
  if (TextApi.isText(text))
    return { path: sibling, offset: before ? text.text.length : 0 };
}

function syncClipboardSelection(element: HTMLElement, editor: SlateEditor) {
  const selection = element.ownerDocument.getSelection();
  if (
    !selection ||
    selection.isCollapsed ||
    !element.contains(selection.anchorNode) ||
    !element.contains(selection.focusNode)
  )
    return;
  const range = editor.api.toSlateRange(selection, {
    exactMatch: false,
    suppressThrow: true,
  });
  // 浏览器已选中文字时，复制和剪切要使用这次选区。
  if (range) editor.tf.select(range);
}

function moveAcrossInlineObject(
  event: KeyboardEvent<HTMLElement>,
  editor: SlateEditor,
) {
  const backwards = event.key === "ArrowLeft";
  if (
    (!backwards && event.key !== "ArrowRight") ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  const selection = event.currentTarget.ownerDocument.getSelection();
  if (!selection?.isCollapsed) return;
  const focus = editor.api.toSlateRange(selection, {
    exactMatch: false,
    suppressThrow: true,
  })?.focus;
  if (!focus) return;
  const selected = editor.api.void({ at: focus });
  let path = selected?.[1];
  if (!selected) {
    const text = editor.api.node(focus.path)?.[0];
    if (!TextApi.isText(text)) return;
    if (backwards && focus.offset === 0 && PathApi.hasPrevious(focus.path)) {
      path = PathApi.previous(focus.path);
    } else if (!backwards && focus.offset === text.text.length) {
      path = PathApi.next(focus.path);
    }
  }
  const object = path && editor.api.node(path)?.[0];
  if (!path || !isNoteInlineObject(object)) return;
  const point =
    !selected && object.type === KEYS.img
      ? editor.api.start(path)
      : pointBesideInlineObject(editor, path, backwards);
  if (!point) return;
  const range = editor.api.toDOMRange({ anchor: point, focus: point });
  if (!range) return;
  // 方向键先选中图片，再进入另一侧的正文。公式继续由编辑按钮接管。
  event.preventDefault();
  event.stopPropagation();
  editor.tf.select(point);
  selection.collapse(range.startContainer, range.startOffset);
}

function placeCaretNearInlineNode(
  event: MouseEvent<HTMLElement>,
  editor: SlateEditor,
) {
  if (event.button !== 0 || event.detail !== 1) return;
  const selection = event.currentTarget.ownerDocument.getSelection();
  if (!selection?.isCollapsed) return;
  const anchor = selection.anchorNode;
  const element = anchor instanceof Element ? anchor : anchor?.parentElement;
  const inline = element?.closest("[data-slate-inline][data-slate-void]");
  if (!inline || !event.currentTarget.contains(inline)) return;
  const node = editor.api.toSlateNode(inline);
  if (!isNoteInlineObject(node)) return;
  const path = editor.api.findPath(node);
  if (!path) return;

  // 原生选区落入行内节点的占位符时，依据实际点击位置落在节点前后。
  const box = inline.getBoundingClientRect();
  const point = pointBesideInlineObject(
    editor,
    path,
    event.clientX < box.left + box.width / 2,
  );
  if (!point) return;
  event.preventDefault();
  editor.tf.focus({ at: point });
}

function serializeVisualNote(editor: SlateEditor) {
  return editor.getApi(MarkdownPlugin).markdown.serialize({
    // 非文本块后的空段落供编辑时落光标，写入内容后才进入正文。
    value: editor.children.filter((node) => {
      const child = node.children[0];
      return !(
        node.type === KEYS.p &&
        node.noteContinuation === true &&
        node.children.length === 1 &&
        TextApi.isText(child) &&
        child.text === ""
      );
    }),
  });
}

function Equation(props: PlateElementProps) {
  const editor = useEditorRef();
  const readOnly = useEditorReadOnly();
  const formula = props.element as TEquationElement;
  const inline = formula.type === KEYS.inlineEquation;
  const [tex, setTex] = useState<string | null>(() =>
    formula.texExpression ? null : "",
  );
  const open = tex !== null && !readOnly;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const finishing = useRef(false);
  const katexRef = useRef<HTMLDivElement>(null);
  const formulaSlot = useRef<HTMLSpanElement>(null);
  useEquationElement({
    element: formula,
    katexRef,
    options: {
      displayMode: !inline,
      throwOnError: false,
      strict: "ignore",
      trust: false,
    },
  });
  useLayoutEffect(() => {
    if (formulaSlot.current) return observeFormulas(formulaSlot.current);
  }, []);
  useEffect(() => {
    if (!open) return;
    // 等编辑器同步完公式块的选区，再将焦点交给公式输入框。
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  function finish(resume: boolean, cancel = false) {
    if (tex === null || finishing.current) return;
    finishing.current = true;
    setTex(null);
    const path = editor.api.findPath(formula);
    if (!path) return;
    const value = cancel ? formula.texExpression : tex;
    const next = inline
      ? pointBesideInlineObject(editor, path, false)
      : undefined;
    const batch = formula.texExpression
      ? editor.tf.withNewBatch
      : editor.tf.withMerging;
    if (!value.trim()) {
      // 空公式没有可保存的 LaTeX 内容。
      const before = inline
        ? pointBesideInlineObject(editor, path, true)
        : editor.api.before(path);
      batch(() => editor.tf.removeNodes({ at: path }));
      if (resume) restoreNoteFocus(editor, before ?? editor.api.start([]));
      return;
    }
    if (value !== formula.texExpression) {
      batch(() => editor.tf.setNodes({ texExpression: value }, { at: path }));
    }
    if (resume)
      restoreNoteFocus(editor, inline ? next : pointAfterBlock(editor, path));
  }

  function focusBesideBlock(event: MouseEvent<HTMLElement>) {
    if (
      readOnly ||
      event.button !== 0 ||
      (event.target instanceof Element &&
        event.target.closest("button, textarea"))
    )
      return;
    const path = editor.api.findPath(formula);
    if (!path) return;
    const control = event.currentTarget.querySelector("button:not([hidden])");
    const bounds = (control ?? event.currentTarget).getBoundingClientRect();
    const before =
      event.clientY < bounds.top ||
      (event.clientY <= bounds.bottom && event.clientX < bounds.left);
    const point = before
      ? editor.api.before(path)
      : pointAfterBlock(editor, path);
    if (!point) return;
    event.preventDefault();
    event.stopPropagation();
    restoreNoteFocus(editor, point);
  }

  return (
    <PlateElement
      {...props}
      as={inline ? "span" : "div"}
      className={styles.noteFormula}
      attributes={{
        ...props.attributes,
        onMouseDown: inline ? undefined : focusBesideBlock,
        onClick: inline ? undefined : focusBesideBlock,
      }}
    >
      <span contentEditable={false}>
        <button
          type="button"
          aria-label="编辑公式"
          className={styles.formulaTrigger}
          hidden={open}
          disabled={readOnly}
          onMouseDown={(event) => {
            if (event.button === 0) event.preventDefault();
          }}
          onClick={(event) => {
            event.stopPropagation();
            finishing.current = false;
            setTex(formula.texExpression);
          }}
        >
          <span ref={formulaSlot} data-formula-fit="inline">
            <span
              ref={katexRef as RefObject<HTMLSpanElement>}
              data-formula-visual=""
            />
          </span>
          {!formula.texExpression && "输入公式"}
        </button>
        {open && (
          <span className={styles.formulaInput} data-inline={inline}>
            <textarea
              ref={inputRef}
              aria-label="LaTeX 公式"
              rows={inline ? 1 : 3}
              value={tex}
              placeholder="输入 LaTeX 公式"
              onChange={(event) =>
                setTex(
                  inline
                    ? event.target.value.replace(/\r?\n/g, " ")
                    : event.target.value,
                )
              }
              onBlur={(event) => {
                if (
                  !event.currentTarget.parentElement?.contains(
                    event.relatedTarget,
                  )
                )
                  finish(false);
              }}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.nativeEvent.isComposing) return;
                if (
                  event.key === "Escape" ||
                  (event.key === "Enter" &&
                    (inline || event.metaKey || event.ctrlKey))
                ) {
                  event.preventDefault();
                  finish(true, event.key === "Escape");
                }
              }}
            />
            <button
              type="button"
              aria-label="完成公式编辑"
              title="完成公式编辑"
              onMouseDown={(event) => event.preventDefault()}
              onBlur={(event) => {
                if (
                  !event.currentTarget.parentElement?.contains(
                    event.relatedTarget,
                  )
                )
                  finish(false);
              }}
              onClick={() => finish(true)}
            >
              <Check aria-hidden="true" />
            </button>
          </span>
        )}
      </span>
      {props.children}
    </PlateElement>
  );
}

const headingInput = { inputRules: [HeadingRules.markdown()] };
const inlineMathInput = MathRules.markdown({
  variant: "$",
}) as InsertTextInputRule<unknown>;
const noteInlineMathInput: InsertTextInputRule<unknown> = {
  ...inlineMathInput,
  apply(context, match) {
    const applied = inlineMathInput.apply(context, match);
    const { editor } = context;
    const selected =
      editor.selection && editor.api.void({ at: editor.selection.focus });
    // 输入末尾的 $ 后，将光标从公式占位符移到同一行的正文。
    if (applied !== false && selected?.[0].type === KEYS.inlineEquation) {
      const after = pointBesideInlineObject(editor, selected[1], false);
      if (after) editor.tf.select(after);
    }
    return applied;
  },
};

const plugins = [
  ParagraphPlugin.withComponent(element("p")),
  H1Plugin.configure(headingInput).withComponent(element("h1")),
  H2Plugin.configure(headingInput).withComponent(element("h2")),
  H3Plugin.configure(headingInput).withComponent(element("h3")),
  H4Plugin.configure(headingInput).withComponent(element("h4")),
  H5Plugin.configure(headingInput).withComponent(element("h5")),
  H6Plugin.configure(headingInput).withComponent(element("h6")),
  BlockquotePlugin.configure({
    inputRules: [BlockquoteRules.markdown()],
  }).withComponent(element("blockquote")),
  HorizontalRulePlugin.withComponent(Rule),
  BoldPlugin.withComponent(leaf("strong")),
  ItalicPlugin.withComponent(leaf("em")),
  CodePlugin.withComponent(leaf("code")),
  StrikethroughPlugin.withComponent(leaf("del")),
  CodeBlockPlugin.withComponent(element("pre")),
  CodeLinePlugin.withComponent(element("div")),
  LinkPlugin.withComponent(element("span")),
  ListPlugin.configure({
    inputRules: [BulletedListRules.markdown(), OrderedListRules.markdown()],
  }),
  TablePlugin.withComponent(Table),
  TableRowPlugin.withComponent(element("tr")),
  TableCellPlugin.withComponent(element("td")),
  TableCellHeaderPlugin.withComponent(element("th")),
  EquationPlugin.configure({
    inputRules: [MathRules.markdown({ variant: "$$", on: "break" })],
  }).withComponent(Equation),
  InlineEquationPlugin.configure({
    inputRules: [noteInlineMathInput],
  }).withComponent(Equation),
  noteImagePlugin,
  noteContinuationPlugin,
  noteMarkdownPlugin,
];

export type NoteFormatCommand = (format: NoteFormat) => void;
export type NoteBodyFocus = (
  point: Pick<MouseEvent, "clientX" | "clientY">,
) => void;
export type NoteImageTarget = (drop?: DragEvent) => {
  insert: (images: NoteImageReference[]) => void;
  caret?: Pick<DOMRect, "left" | "top" | "bottom"> | null;
};
type EditorProps = {
  value: string;
  onChange: (value: string) => void;
  onUnsupported: () => void;
  command: RefObject<NoteFormatCommand | null>;
  focusBody: RefObject<NoteBodyFocus | null>;
  imageTarget: RefObject<NoteImageTarget | null>;
  insertingImage: boolean;
  disabled: boolean;
};

function VisualNoteEditor({
  value,
  onChange,
  onUnsupported,
  command,
  focusBody,
  imageTarget,
  insertingImage,
  disabled,
}: EditorProps) {
  const [initial] = useState(value);
  const editor = usePlateEditor({
    plugins,
    shouldNormalizeEditor: true,
    value: initial
      ? (instance) =>
          instance
            .getApi(MarkdownPlugin)
            .markdown.deserialize(normalizeMathDelimiters(initial))
      : [{ type: KEYS.p, children: [{ text: "" }] }],
  });
  const [baseline] = useState(() => serializeVisualNote(editor));
  const [compatible] = useState(
    () => initial === "" || sameMarkdownContent(initial, baseline),
  );
  const imageSelection = useRef<EditorSelection | undefined>(undefined);

  useEffect(() => {
    if (!compatible) onUnsupported();
  }, [compatible, onUnsupported]);

  useLayoutEffect(() => {
    if (!compatible) return;
    imageTarget.current = (drop) => {
      const selection = window.getSelection();
      const at =
        (drop && editor.api.findEventRange(drop)) ??
        (selection &&
          editor.api.toSlateRange(selection, {
            exactMatch: false,
            suppressThrow: true,
          })) ??
        editor.selection ??
        editor.api.end([]);
      const range = drop && at && editor.api.range(at);
      return {
        caret: range
          ? editor.api.toDOMRange(range)?.getBoundingClientRect()
          : undefined,
        insert(images) {
          if (at) editor.tf.select(at);
          editor.tf.insertNodes(images.map(noteImageParagraph), {
            removeEmpty: true,
            select: true,
          });
          const imagePath =
            editor.selection &&
            editor.api.above<TElement>({
              at: editor.selection.focus,
              match: { type: KEYS.p },
            })?.[1];
          const next = imagePath && pointAfterBlock(editor, imagePath);
          if (next) editor.tf.select(next);
          imageSelection.current = editor.selection;
        },
      };
    };
    return () => {
      imageTarget.current = null;
    };
  }, [compatible, editor, imageTarget]);

  useLayoutEffect(() => {
    if (disabled || insertingImage || imageSelection.current === undefined)
      return;
    const selection = imageSelection.current;
    const frame = requestAnimationFrame(() => {
      imageSelection.current = undefined;
      restoreNoteFocus(editor, selection ?? undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [disabled, editor, insertingImage]);

  useLayoutEffect(() => {
    focusBody.current = ({ clientX, clientY }) => {
      const content = editor.api.toDOMNode(editor);
      const bounds = content?.getBoundingClientRect();
      if (
        content &&
        bounds &&
        clientY >= bounds.top &&
        clientY < bounds.bottom
      ) {
        const document = content.ownerDocument;
        const before = clientX < bounds.left;
        const x = Math.max(
          bounds.left + 1,
          Math.min(clientX, bounds.right - 1),
        );
        const image = document
          .elementFromPoint(x, clientY)
          ?.closest("[data-note-image]");
        const node =
          image && content.contains(image) && editor.api.toSlateNode(image);
        const path = node && editor.api.findPath(node);
        const inline = path && pointBesideInlineObject(editor, path, before);
        const range = document.caretRangeFromPoint?.(x, clientY);
        const point =
          inline ||
          (range && content.contains(range.startContainer)
            ? editor.api.toSlateRange(range, {
                exactMatch: false,
                suppressThrow: true,
              })?.focus
            : undefined);
        if (point) {
          restoreNoteFocus(editor, point);
          return;
        }
      }
      editor.tf.focus({ edge: "endEditor" });
    };
    command.current = (format) => {
      if (!compatible) return;
      if (format === "formula" || format === "inline-formula") {
        // 记录插入位置后释放正文的选区，由新公式的输入框接管焦点。
        const at = editor.selection?.focus ?? editor.api.end([]);
        editor.tf.blur();
        editor.tf.deselect();
        editor.tf.withNewBatch(() => {
          if (format === "inline-formula") {
            editor
              .getTransforms(InlineEquationPlugin)
              .insert.inlineEquation("", { at });
          } else {
            editor.getTransforms(EquationPlugin).insert.equation({ at });
          }
        });
        return;
      }
      editor.tf.focus();
      if (format === "bold" || format === "italic" || format === "code") {
        editor.tf.toggleMark(format);
      } else if (format === "bullet" || format === "ordered") {
        toggleList(editor, {
          listStyleType:
            format === "bullet" ? ListStyleType.Disc : ListStyleType.Decimal,
        });
      } else if (format === "table") {
        insertTable(
          editor,
          { rowCount: 3, colCount: 2, header: true },
          { select: true },
        );
      } else if (format === "quote") {
        editor.tf.toggleBlock(KEYS.blockquote, { wrap: true });
      } else if (format === "paragraph") {
        const blocks: string[] = [
          KEYS.p,
          KEYS.h1,
          KEYS.h2,
          KEYS.h3,
          KEYS.h4,
          KEYS.h5,
          KEYS.h6,
          KEYS.blockquote,
        ];
        editor.tf.setNodes(
          { type: KEYS.p },
          {
            match: (node) =>
              "type" in node &&
              typeof node.type === "string" &&
              blocks.includes(node.type),
          },
        );
      } else {
        editor.tf.toggleBlock(format);
      }
    };
    return () => {
      focusBody.current = null;
      command.current = null;
    };
  }, [command, compatible, editor, focusBody]);

  return (
    <Plate
      editor={editor}
      readOnly={disabled || insertingImage || !compatible}
      onValueChange={() => {
        if (compatible && !disabled) {
          const next = serializeVisualNote(editor);
          onChange(next === baseline ? initial : next);
        }
      }}
    >
      <PlateContent
        className={`${bodyStyles.content} ${styles.visualEditor}`}
        aria-label="笔记正文"
        placeholder="写下笔记…"
        onCopy={(event) => syncClipboardSelection(event.currentTarget, editor)}
        onCut={(event) => syncClipboardSelection(event.currentTarget, editor)}
        onKeyDown={(event) => {
          if (
            disabled ||
            insertingImage ||
            event.nativeEvent.isComposing ||
            event.target !== event.currentTarget
          )
            return;
          if (event.shiftKey && event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            editor.tf.insertSoftBreak();
          } else {
            moveAcrossInlineObject(event, editor);
          }
        }}
        onClick={(event) => {
          if (!disabled && !insertingImage && compatible)
            placeCaretNearInlineNode(event, editor);
        }}
      />
    </Plate>
  );
}

function SourceNoteEditor({
  value,
  onChange,
  command,
  focusBody,
  imageTarget,
  disabled,
  insertingImage,
}: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<EditorView | null>(null);
  const [stateOptions] = useState(() => new Compartment());
  const [initial] = useState(value);
  const change = useRef(onChange);
  useLayoutEffect(() => {
    change.current = onChange;
  }, [onChange]);
  useLayoutEffect(() => {
    const view = new EditorView({
      state: EditorState.create({
        doc: initial,
        extensions: [
          lineNumbers(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          markdown(),
          syntaxHighlighting(defaultHighlightStyle),
          EditorView.lineWrapping,
          stateOptions.of(EditorState.readOnly.of(false)),
          EditorView.contentAttributes.of({ "aria-label": "Markdown 源码" }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) change.current(update.state.doc.toString());
          }),
        ],
      }),
      parent: host.current!,
    });
    instance.current = view;
    focusBody.current = () => {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
    };
    imageTarget.current = (drop) => {
      const position = drop && view.posAtCoords(drop);
      const { from, to } =
        typeof position === "number"
          ? { from: position, to: position }
          : view.state.selection.main;
      return {
        caret: drop ? view.coordsAtPos(from) : undefined,
        insert(images) {
          const references = images.map(noteImageMarkdown).join("\n\n");
          const insert = (from > 0 ? "\n\n" : "") + references + "\n\n";
          view.dispatch({
            changes: { from, to, insert },
            selection: { anchor: from + insert.length },
            scrollIntoView: true,
          });
          view.focus();
        },
      };
    };
    command.current = (format) => {
      const { from, to } = view.state.selection.main;
      const { anchor, head, ...changes } = formatNoteSource(
        view.state.doc.toString(),
        from,
        to,
        format,
      );
      view.dispatch({
        changes,
        selection: { anchor, head },
        scrollIntoView: true,
      });
      view.focus();
    };
    return () => {
      focusBody.current = null;
      command.current = null;
      imageTarget.current = null;
      instance.current = null;
      view.destroy();
    };
  }, [command, focusBody, imageTarget, initial, stateOptions]);
  useLayoutEffect(() => {
    instance.current?.dispatch({
      effects: stateOptions.reconfigure(
        EditorState.readOnly.of(disabled || insertingImage),
      ),
    });
  }, [disabled, insertingImage, stateOptions]);
  return <div className={styles.sourceEditor} ref={host} />;
}

export default function NoteBodyEditor({
  mode,
  ...props
}: EditorProps & { mode: NoteMode }) {
  return mode === "visual" ? (
    <VisualNoteEditor {...props} />
  ) : (
    <SourceNoteEditor {...props} />
  );
}

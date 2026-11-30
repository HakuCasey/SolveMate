import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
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
import { CodeBlockPlugin, CodeLinePlugin } from "@platejs/code-block/react";
import { LinkPlugin } from "@platejs/link/react";
import { ListStyleType, toggleList } from "@platejs/list";
import { ListPlugin } from "@platejs/list/react";
import {
  EquationPlugin,
  InlineEquationPlugin,
  useEquationElement,
} from "@platejs/math/react";
import { insertTable } from "@platejs/table";
import {
  TableCellHeaderPlugin,
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from "@platejs/table/react";
import { MarkdownPlugin } from "@platejs/markdown";
import { KEYS, type TEquationElement } from "platejs";
import {
  ParagraphPlugin,
  Plate,
  PlateContent,
  PlateElement,
  PlateLeaf,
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
function Equation(props: PlateElementProps) {
  const editor = useEditorRef();
  const formula = props.element as TEquationElement;
  const inline = formula.type === KEYS.inlineEquation;
  const [editing, setEditing] = useState(!formula.texExpression);
  const katexRef = useRef<HTMLDivElement>(null);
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
  return (
    <PlateElement
      {...props}
      as={inline ? "span" : "div"}
      className={styles.noteFormula}
    >
      <span contentEditable={false}>
        <button
          type="button"
          aria-label="编辑公式"
          hidden={editing}
          onClick={() => setEditing(true)}
        >
          <span ref={katexRef as RefObject<HTMLSpanElement>} />
        </button>
        {editing && (
          <input
            aria-label="LaTeX 公式"
            autoFocus
            value={formula.texExpression}
            placeholder="输入 LaTeX 公式"
            onChange={(event) =>
              editor.tf.setNodes(
                { texExpression: event.target.value },
                { at: formula },
              )
            }
            onBlur={() => setEditing(false)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "Escape") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        )}
      </span>
      {props.children}
    </PlateElement>
  );
}

const plugins = [
  ParagraphPlugin.withComponent(element("p")),
  H1Plugin.withComponent(element("h1")),
  H2Plugin.withComponent(element("h2")),
  H3Plugin.withComponent(element("h3")),
  H4Plugin.withComponent(element("h4")),
  H5Plugin.withComponent(element("h5")),
  H6Plugin.withComponent(element("h6")),
  BlockquotePlugin.withComponent(element("blockquote")),
  HorizontalRulePlugin.withComponent(Rule),
  BoldPlugin.withComponent(leaf("strong")),
  ItalicPlugin.withComponent(leaf("em")),
  CodePlugin.withComponent(leaf("code")),
  StrikethroughPlugin.withComponent(leaf("del")),
  CodeBlockPlugin.withComponent(element("pre")),
  CodeLinePlugin.withComponent(element("div")),
  LinkPlugin.withComponent(element("span")),
  ListPlugin,
  TablePlugin.withComponent(Table),
  TableRowPlugin.withComponent(element("tr")),
  TableCellPlugin.withComponent(element("td")),
  TableCellHeaderPlugin.withComponent(element("th")),
  EquationPlugin.withComponent(Equation),
  InlineEquationPlugin.withComponent(Equation),
  noteMarkdownPlugin,
];

export type NoteFormatCommand = (format: NoteFormat) => void;
type EditorProps = {
  value: string;
  onChange: (value: string) => void;
  onUnsupported: () => void;
  command: RefObject<NoteFormatCommand | null>;
  disabled: boolean;
};

function VisualNoteEditor({
  value,
  onChange,
  onUnsupported,
  command,
  disabled,
}: EditorProps) {
  const [initial] = useState(value);
  const editor = usePlateEditor({
    plugins,
    value: initial
      ? (instance) =>
          instance
            .getApi(MarkdownPlugin)
            .markdown.deserialize(normalizeMathDelimiters(initial))
      : [{ type: KEYS.p, children: [{ text: "" }] }],
  });
  const [baseline] = useState(() =>
    editor.getApi(MarkdownPlugin).markdown.serialize(),
  );
  const [compatible] = useState(
    () => initial === "" || sameMarkdownContent(initial, baseline),
  );

  useEffect(() => {
    if (!compatible) onUnsupported();
  }, [compatible, onUnsupported]);

  useLayoutEffect(() => {
    command.current = (format) => {
      if (!compatible) return;
      editor.tf.focus();
      if (format === "bold" || format === "italic" || format === "code") {
        editor.tf.toggleMark(format);
      } else if (format === "bullet" || format === "ordered") {
        toggleList(editor, {
          listStyleType:
            format === "bullet" ? ListStyleType.Disc : ListStyleType.Decimal,
        });
      } else if (format === "table") {
        insertTable(editor, { rowCount: 3, colCount: 2, header: true });
      } else if (format === "formula") {
        editor.getTransforms(EquationPlugin).insert.equation();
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
        editor.tf.toggleBlock(format === "quote" ? KEYS.blockquote : format);
      }
    };
    return () => {
      command.current = null;
    };
  }, [command, compatible, editor]);

  return (
    <Plate
      editor={editor}
      readOnly={disabled || !compatible}
      onValueChange={() => {
        if (compatible && !disabled) {
          const next = editor.getApi(MarkdownPlugin).markdown.serialize();
          onChange(next === baseline ? initial : next);
        }
      }}
    >
      <PlateContent
        className={`${bodyStyles.content} ${styles.visualEditor}`}
        aria-label="笔记正文"
        placeholder="写下笔记…"
      />
    </Plate>
  );
}

function SourceNoteEditor({ value, onChange, command, disabled }: EditorProps) {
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
      command.current = null;
      instance.current = null;
      view.destroy();
    };
  }, [command, initial, stateOptions]);
  useLayoutEffect(() => {
    instance.current?.dispatch({
      effects: stateOptions.reconfigure(EditorState.readOnly.of(disabled)),
    });
  }, [disabled, stateOptions]);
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

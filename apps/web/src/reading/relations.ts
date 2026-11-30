import type {
  AppData,
  Conversation,
  Course,
  LearningLocation,
  Material,
  Note,
  MaterialLocation,
  ReadingReference,
  NoteOrigin,
} from "@solvemate/contracts";
import type { OfficialLibrary } from "../content/library";
import { materialMembership } from "./library";
import {
  messageReadingReferences,
  isSupportedReadingLocation,
  UNSUPPORTED_READING_REFERENCE,
} from "./reference";
import { locationForOrigin } from "@solvemate/contracts";
import { materialLocation } from "../materials/location";
import { officialEntryId } from "../content/entries";
import { pageSelectionLabel } from "./page-selection";

/** 资料身份不含学科名称、页码或版本；位置与版本仍由原记录各自保留。 */
export function learningMaterialId(source: LearningLocation): string {
  return "materialId" in source
    ? source.questionId
      ? `${source.materialId}:${source.questionId}`
      : source.materialId
    : source.kind === "questions"
      ? `${officialEntryId(source)}:${source.itemId}`
      : officialEntryId(source);
}

export { sourceForNote } from "../state/note-origins";

function sourcesForConversation(conversation: Conversation) {
  const sources: LearningLocation[] = [];
  if (conversation.material) sources.push(conversation.material);
  if (conversation.selection) sources.push(conversation.selection);
  for (const message of conversation.messages) {
    for (const reference of messageReadingReferences(message)) {
      if (reference.material) sources.push(reference.material);
      if (reference.selection) sources.push(reference.selection);
    }
  }
  return sources;
}

export class LearningMaterial {
  readonly id: string;
  readonly title: string;
  readonly position: string;
  readonly subjectId: string | null;
  readonly subjectTitle: string;
  readonly available: boolean;
  readonly removed: boolean;
  constructor(
    readonly source: LearningLocation,
    _courses: Course[],
    materials: Material[],
    official: OfficialLibrary,
  ) {
    this.id = learningMaterialId(source);
    // 已知旧位置只转换标识，不再从课程包另建一份资料对象。
    this.source =
      "materialId" in source || !isSupportedReadingLocation(source)
        ? source
        : materialLocation(source);
    const location = "materialId" in this.source ? this.source : null;
    const material = materials.find((item) => item.id === location?.materialId);
    const membership = materialMembership(material, official.directory);
    this.title = material?.title ?? "原资料不可用";
    this.position = location
      ? (location.questionId ?? `第 ${location.pageNumber} 页`)
      : UNSUPPORTED_READING_REFERENCE;
    this.subjectId = membership.subjectId;
    this.subjectTitle =
      official.directory.byId.get(material?.subjectId ?? "")?.title ?? "未分类";
    this.available = !!material;
    this.removed = !!material && membership.state === "removed";
  }

  get readingLabel() {
    if (!isSupportedReadingLocation(this.source))
      return UNSUPPORTED_READING_REFERENCE;
    return `${this.title} · ${this.position}`;
  }
  readingLabelForPages(pages: number[]) {
    return "materialId" in this.source && pages.length
      ? `${this.title} · ${pageSelectionLabel(pages)}`
      : this.readingLabel;
  }
  /** 空正文仅用于保存读取失败的问题；提交 Harness 前必须读取成功。 */
  contextReference(content = "", pageNumbers?: number[]): ReadingReference {
    const selectedPages: [number, ...number[]] | undefined = pageNumbers?.length
      ? [pageNumbers[0], ...pageNumbers.slice(1)]
      : undefined;
    const source =
      "materialId" in this.source && selectedPages
        ? { ...this.source, pageNumber: selectedPages[0] }
        : this.source;
    return {
      title: selectedPages
        ? this.readingLabelForPages(selectedPages)
        : this.readingLabel,
      content,
      ...(selectedPages ? { pageNumbers: selectedPages } : {}),
      selection: "materialId" in source ? null : { ...source },
      ...("materialId" in source
        ? { material: { ...source }, quoteKind: "page" as const }
        : source.kind === "textbooks"
          ? { quoteKind: "page" as const }
          : {}),
    };
  }
  async readContext(readPage: (location: MaterialLocation) => Promise<string>) {
    if (!isSupportedReadingLocation(this.source))
      throw new Error(UNSUPPORTED_READING_REFERENCE);
    if (!this.available)
      throw new Error(
        "关联资料或版本暂不可用，问题和原位置已保留，请刷新资料后重试。",
      );
    const text =
      "materialId" in this.source ? await readPage(this.source) : undefined;
    if (!text?.trim())
      throw new Error(
        "关联内容没有可读取的文字，当前暂不支持图片识别。问题已保留，请补充文字或在普通对话中继续。",
      );
    if (text.length > 100000)
      throw new Error(
        "关联页文字超过 100,000 字符，问题已保留，请换页或在普通对话中继续。",
      );
    return this.contextReference(text);
  }
  get context() {
    if (!isSupportedReadingLocation(this.source))
      return UNSUPPORTED_READING_REFERENCE;
    return "materialId" in this.source
      ? `${this.title} · ${this.position}`
      : `${this.subjectTitle} · ${this.source.kind === "textbooks" ? this.position : this.title}`;
  }
}

/** 关联从原记录生成，不另存计数或关联表，避免页面间出现第二套状态。 */
export class LearningRelations {
  private conversations = new Map<string, Conversation[]>();
  private notes = new Map<string, Note[]>();
  private noteConversations = new Map<string, Conversation[]>();
  private conversationsById = new Map<string, Conversation>();
  constructor(
    data: Pick<AppData, "conversations" | "noteLibrary">,
    private readonly courses: Course[],
    private readonly materials: Material[],
    private readonly official: OfficialLibrary,
  ) {
    for (const conversation of data.conversations) {
      if (conversation.status === "deleted") continue;
      this.conversationsById.set(conversation.id, conversation);
      const ids = new Set(
        sourcesForConversation(conversation).map(learningMaterialId),
      );
      for (const id of ids) {
        const list = this.conversations.get(id) ?? [];
        list.push(conversation);
        this.conversations.set(id, list);
      }
      // 从笔记发起的对话，以及在消息中引用笔记的对话，均按笔记编号去重。
      const noteIds = new Set<string>();
      if (conversation.noteId) noteIds.add(conversation.noteId);
      for (const message of conversation.messages) {
        for (const reference of messageReadingReferences(message))
          if (reference.note) noteIds.add(reference.note.noteId);
      }
      for (const id of noteIds) {
        const list = this.noteConversations.get(id) ?? [];
        list.push(conversation);
        this.noteConversations.set(id, list);
      }
    }
    for (const index of [this.conversations, this.noteConversations])
      for (const list of index.values())
        list.sort(
          (a, b) =>
            (b.lastActivityAt ?? b.createdAt ?? 0) -
            (a.lastActivityAt ?? a.createdAt ?? 0),
        );
    for (const note of data.noteLibrary?.notes ?? []) {
      const sources = note.origins.flatMap((origin) => {
        const source = locationForOrigin(origin);
        if (source) return [source];
        if (origin.kind !== "conversation") return [];
        const conversation = this.conversationsById.get(origin.conversationId);
        return conversation
          ? sourcesForConversation({
              ...conversation,
              messages: conversation.messages.filter((item) =>
                origin.messageIds.includes(item.id),
              ),
            })
          : [];
      });
      for (const id of new Set(sources.map(learningMaterialId))) {
        const list = this.notes.get(id) ?? [];
        list.push(note);
        this.notes.set(id, list);
      }
    }
  }
  material(source: LearningLocation) {
    return new LearningMaterial(
      source,
      this.courses,
      this.materials,
      this.official,
    );
  }
  describeOrigin(origin: NoteOrigin) {
    const location = locationForOrigin(origin);
    if (location) {
      const material = this.material(location);
      return {
        label: `${material.title} · ${material.position}${material.removed ? "（资料已从列表删除）" : ""}`,
        available: material.available,
        location,
        message: null,
      };
    }
    if (origin.kind !== "conversation")
      throw new Error("Unsupported note origin.");
    const conversation = this.conversationsById.get(origin.conversationId);
    const label = conversation?.title ?? "原对话不可用";
    const message = {
      conversationId: origin.conversationId,
      messageIds: [...origin.messageIds] as [string, ...string[]],
    };
    return {
      label,
      available:
        !!conversation &&
        origin.messageIds.every((id) =>
          conversation.messages.some((item) => item.id === id),
        ),
      location: null,
      message,
    };
  }
  relatedToNote(note: Note) {
    return {
      origins: note.origins.map((origin) => this.describeOrigin(origin)),
      conversations: this.noteConversations.get(note.id) ?? [],
    };
  }
  related(source: LearningLocation) {
    const id = learningMaterialId(source);
    return {
      conversations: this.conversations.get(id) ?? [],
      notes: this.notes.get(id) ?? [],
    };
  }
}

import type {
  AppData,
  Conversation,
  Course,
  LearningLocation,
  Material,
  Note,
  Message,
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
  return "materialId" in source ? source.materialId : officialEntryId(source);
}

export { sourceForNote } from "../state/note-origins";

const messageReferences = new WeakMap<
  Message,
  { locations: LearningLocation[]; noteIds: string[] }
>();

function referenceIndex(message: Message) {
  const cached = messageReferences.get(message);
  if (cached) return cached;
  const locations: LearningLocation[] = [];
  const noteIds: string[] = [];
  for (const reference of messageReadingReferences(message)) {
    if (reference.material) {
      const location = reference.material;
      locations.push(
        ...(reference.pageNumbers?.map((pageNumber) => ({
          ...location,
          pageNumber,
        })) ?? [location]),
      );
    }
    if (reference.selection) locations.push(reference.selection);
    if (reference.note) noteIds.push(reference.note.noteId);
  }
  const index = { locations, noteIds };
  messageReferences.set(message, index);
  return index;
}

const conversationReferences = new WeakMap<
  Conversation,
  {
    locations: LearningLocation[];
    noteIds: Set<string>;
    messages: Map<string, Message>;
  }
>();

function conversationReferenceIndex(conversation: Conversation) {
  const cached = conversationReferences.get(conversation);
  if (cached) return cached;
  const locations: LearningLocation[] = [];
  if (conversation.material) locations.push(conversation.material);
  if (conversation.selection) locations.push(conversation.selection);
  const noteIds = new Set<string>();
  if (conversation.noteId) noteIds.add(conversation.noteId);
  const messages = new Map<string, Message>();
  for (const message of conversation.messages) {
    messages.set(message.id, message);
    const references = referenceIndex(message);
    locations.push(...references.locations);
    for (const id of references.noteIds) noteIds.add(id);
  }
  const index = { locations, noteIds, messages };
  conversationReferences.set(conversation, index);
  return index;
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
      ? `第 ${location.pageNumber} 页`
      : UNSUPPORTED_READING_REFERENCE;
    this.subjectId = membership.subjectId;
    this.subjectTitle =
      official.directory.byId.get(material?.subjectId ?? "")?.title ?? "未分类";
    this.available = !!material && !material.availability?.copiesRemoved;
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
  /** 正文和交给 Harness 读取的 PDF 页码分别保存。 */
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
    if (
      !("materialId" in this.source) ||
      !isSupportedReadingLocation(this.source)
    )
      throw new Error(UNSUPPORTED_READING_REFERENCE);
    if (!this.available)
      throw new Error(
        "关联资料或版本暂不可用，问题和原位置已保留，请刷新资料后重试。",
      );
    const text = await readPage(this.source);
    if (!text.trim() && this.source.pageNumber)
      return this.contextReference("", [this.source.pageNumber]);
    if (!text.trim())
      throw new Error("关联内容没有可读取的文字，问题和原位置已保留。");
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
      const index = conversationReferenceIndex(conversation);
      const ids = new Set(index.locations.map(learningMaterialId));
      for (const id of ids) {
        const list = this.conversations.get(id) ?? [];
        list.push(conversation);
        this.conversations.set(id, list);
      }
      for (const id of index.noteIds) {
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
      const sources = this.noteSources(note);
      for (const id of new Set(sources.map(learningMaterialId))) {
        const list = this.notes.get(id) ?? [];
        list.push(note);
        this.notes.set(id, list);
      }
    }
  }
  private noteSources(note: Note) {
    return note.origins.flatMap((origin) => {
      const source = locationForOrigin(origin);
      if (source) return [source];
      if (origin.kind !== "conversation") return [];
      const conversation = this.conversationsById.get(origin.conversationId);
      if (!conversation) return [];
      const { messages } = conversationReferenceIndex(conversation);
      return [
        ...(conversation.material ? [conversation.material] : []),
        ...(conversation.selection ? [conversation.selection] : []),
        ...origin.messageIds.flatMap((id) => {
          const message = messages.get(id);
          return message ? referenceIndex(message).locations : [];
        }),
      ];
    });
  }
  referencesForDeletion(materialId: string) {
    const pagesFor = (locations: LearningLocation[]) => {
      const pages = locations.flatMap((original) => {
        if (!isSupportedReadingLocation(original)) return [];
        const location =
          "materialId" in original ? original : materialLocation(original);
        return location.materialId === materialId && location.pageNumber
          ? [location.pageNumber]
          : [];
      });
      return pages.length ? pageSelectionLabel(pages) : undefined;
    };
    return (
      [
        {
          label: "对话",
          records: (this.conversations.get(materialId) ?? []).map((item) => ({
            item,
            pages: pagesFor(conversationReferenceIndex(item).locations),
          })),
        },
        {
          label: "笔记",
          records: (this.notes.get(materialId) ?? []).map((item) => ({
            item,
            pages: pagesFor(this.noteSources(item)),
          })),
        },
      ] as const
    ).filter(({ records }) => records.length);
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
        title: material.title,
        detail: material.available ? material.position : undefined,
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
      title: label,
      detail: undefined,
      available:
        !!conversation &&
        origin.messageIds.every((id) =>
          conversationReferenceIndex(conversation).messages.has(id),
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

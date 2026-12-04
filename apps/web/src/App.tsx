import { DiscoveryPage } from "./discovery/DiscoveryPage";
import { useDataRefresh } from "./refresh/useDataRefresh";
import { useListOrders } from "./storage/useListOrders";
import { moveEntries } from "./state/entry-order";
import { useOperationAttention } from "./operations/useOperationAttention";
import { operations } from "./operations/store";
import { materialLocation as toMaterialLocation } from "./materials/location";
import { activeSessionBinding } from "./ai/session-bindings";
import { servicePlan, type ServicePlan } from "./ai/service-selection";
import { StudyProvider } from "./study/StudyProvider";
import {
  studyActivities,
  generatingReplyId,
  aiStudyEvent,
} from "./study/policy";
import { createQuestionMessage, recordQuestion } from "./state/questions";
import {
  consumeConversationDraft,
  conversationDraft,
  conversationDraftKey,
  hasConversationDraft,
  storeConversationDraft,
  restoreSavedDraft,
} from "./state/conversation-drafts";
import { dataEqual } from "./refresh/merge";
import { ConversationLimitDialog } from "./components/ConversationLimitDialog";
import {
  isConversationLimitError,
  requireConversationLimits,
} from "./state/conversation-limits";
import { SelectionActionsProvider } from "./reading/SelectionActions";
import { SelectionNoteDialog } from "./components/SelectionNoteDialog";
import { StatusBar } from "./status/StatusBar";
import { ConversationStatus } from "./status/ConversationStatus";
import { dataRefresh } from "./refresh/coordinator";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { OfficialLibrary } from "./content/library";
import { OfficialLibraryService } from "./content/library-service";
import { BookOpen, NotebookPen } from "lucide-react";
import { truncateNoteTitle } from "@solvemate/contracts";
import type {
  AppData,
  Subject,
  Conversation,
  ConversationDraft,
  ReadingSelection,
  Robot,
  MaterialLocation,
  Material,
  ReadingReference,
  SessionBinding,
  LearningLocation,
  Message,
  MessageSource,
} from "@solvemate/contracts";
import {
  addNotebook,
  applyNoteAction,
  noteTags,
  customNoteTagIds,
  notePreview,
  createNote,
  editNote,
  importNotes,
  unclassifiedNotebookId,
  validateNoteDestination,
  type NoteDestination,
} from "./state/notes";
import { LearningRelations, LearningMaterial } from "./reading/relations";
import { RelatedLearning } from "./components/RelatedLearning";
import {
  NoteEditorDialog,
  type NoteEditorTarget,
} from "./components/NoteEditorDialog";
import { NoteCreationDialog } from "./components/NoteCreationDialog";
import { NoteExitDialog } from "./components/NoteExitDialog";
import { isRobotModified } from "./state/robots";
import {
  resolveConversationAi,
  resolveDefaults,
  initialConversationAi,
  type RobotAiConfig,
} from "./ai/robot-config";
import { useAiService } from "./ai/useAiService";
import { localAi } from "./ai/local-api";
import {
  useOfficialContent,
  type OfficialContent,
} from "./content/useOfficialContent";
import { setContentServiceUrl } from "./content/settings";
import { ContentManager } from "./components/ContentManager";
import { useLocalData, useUserStorageStatus } from "./storage/useLocalData";
import {
  createConversation,
  saveUnsentConversation,
  replaceRobots,
  updateConversation,
  type ConversationChange,
  deleteConversation,
  applyRobotAi,
} from "./state/conversations";
import { NotebookList } from "./components/NotebookList";
import { useNotebookSelection } from "./components/useNotebookSelection";
import { ConversationList } from "./components/ConversationList";
import { SidebarLayout } from "./components/SidebarLayout";
import { Sidebar } from "./components/Sidebar";
import { BackupDialog } from "./components/BackupDialog";
import { SubjectDialog, type SubjectAction } from "./components/SubjectDialog";
import {
  addSubject,
  renameSubject,
  removeSubject,
  subjectOrderScope,
  createSubjectDirectory,
} from "./state/subjects";
import { SubjectContentList } from "./components/SubjectContentList";
import type { MaterialNavigation } from "./materials/MaterialActions";
import { ContentPickerDialog } from "./components/ContentPickerDialog";
import { ContentPickerPage } from "./components/ContentPickerPage";
import { ContentTabs } from "./components/ContentTabs";
import { useOpenTabs } from "./components/useOpenTabs";
import {
  useConversationTabs,
  availableConversationTabs,
  emptyConversationTabs,
  type ConversationScope,
} from "./components/useConversationTabs";
import { NoteReader } from "./components/NoteReader";
import { useMaterialVersion } from "./materials/useMaterialVersion";
import { scopeForMaterial, type LibraryScope } from "./reading/library";
import { ChatPanel } from "./components/ChatPanel";
import { RobotAiPicker, type RobotAiTarget } from "./components/RobotAiPicker";
import { ResizableColumns } from "./components/ResizableColumns";
import {
  ConversationSwitchDialog,
  type ConversationSwitch,
} from "./components/ConversationSwitchDialog";
import { addImportedRobot } from "./state/robot-transfer";
import { RobotsPage } from "./components/RobotsPage";
import { PwaControls } from "./components/PwaControls";
import { useMaterials } from "./materials/useMaterials";
const MaterialReader = lazy(() =>
  import("./materials/MaterialReader").then((module) => ({
    default: module.MaterialReader,
  })),
);
import { materialApi } from "./materials/api";
import { locationKey } from "./materials/api";
import {
  appendReference,
  noteReference,
  isPageReferenceFor,
  readingKey,
  validateReferenceCount,
  isSupportedReadingLocation,
  UNSUPPORTED_READING_REFERENCE,
} from "./reading/reference";
import { mergePageSelection } from "./reading/page-selection";
import { useReadingState } from "./reading/useReadingState";
import {
  emptyReadingPosition,
  readingDocumentKey,
  restoreReadingLocation,
  readingLocationForConversation,
  type ReadingScroll,
} from "./reading/state";
import type { ReactNode } from "react";
import { applyTheme } from "./theme/theme";
import { findTheme } from "./theme/presets";
import { useTeachingSkills } from "./research/useTeachingSkills";
import {
  RobotWorkspaceSwitch,
  type RobotWorkspaceSection,
} from "./components/RobotWorkspaceSwitch";
import { useSkillChangeConfirmation } from "./research/useSkillChangeConfirmation";
import { SkillEditor } from "./research/SkillEditor";
import { useSkillWorkspace } from "./research/useSkillWorkspace";
import {
  getSkillDraft,
  restoreRobotWorkspaceChat,
  skillDialogueScope,
  skillDialogueContext,
  canTrySkill,
} from "./research/skill-dialogue";
import { ResearchSkillPicker } from "./research/ResearchSkillPicker";
import {
  researchWorkspace,
  changeResearch,
  restoreResearch,
  restoreResearchConversation,
} from "./research/state";
import styles from "./App.module.css";
import { questionRequest } from "./ai/question-request";
import { useSendQueue } from "./ai/useSendQueue";
import { appStorage } from "./storage/local-service";
import { DraftWrites } from "./storage/draft-writes";
import {
  loadReloadCheckpoint,
  saveReloadCheckpoint,
  clearReloadCheckpoint,
} from "./pwa/reload-checkpoint";
import { refreshAfterApplicationUpdate } from "./pwa/reload-refresh";
import { RefreshControls } from "./refresh/RefreshControls";
import { unsavedForms, removeStoredFormDrafts } from "./refresh/drafts";
import { logError } from "./logger";
import { useSaveFeedback } from "./components/SaveFeedback";
import { isRecordUpgradeFailure } from "./storage/local-client";
import { UserDataUpgradeSteps } from "./components/UserDataUpgrade";
import { useNoteDraft } from "./components/useNoteDraft";

type View =
  | "reading"
  | "conversations"
  | "notes"
  | "teaching"
  | "robots"
  | "content"
  | "materials"
  | "library";

const noteTabKey = (id: string) => id;
const subjectListDraftKey = "pdf";

export function App() {
  return <LocalWorkspace />;
}

function LocalWorkspace() {
  const content = useOfficialContent();
  return <Workspace content={content} />;
}

function Workspace({ content }: { content: OfficialContent }) {
  const storageStatus = useUserStorageStatus();
  const listOrders = useListOrders();
  const subjectOrder = listOrders.orders?.[subjectOrderScope];
  const showSaved = useSaveFeedback();
  const [reloadCheckpoint] = useState(loadReloadCheckpoint);
  const [chatDraftEdits, setChatDraftEdits] = useState<
    NonNullable<AppData["drafts"]>
  >(() => {
    const saved = reloadCheckpoint.value;
    const drafts = { ...saved?.drafts };
    // 旧更新快照把选段单独放在阅读状态中，读入后合到对应的输入。
    for (const [key, references] of Object.entries(
      saved?.reading.references ?? {},
    )) {
      if (references.length)
        drafts[key] = { ...conversationDraft(drafts[key]), references };
    }
    return drafts;
  });
  const {
    state: readingState,
    updatePosition,
    updateDocument,
    updateContextPages,
    rememberLocation,
    restoreProgress,
  } = useReadingState(reloadCheckpoint.value?.reading);
  const { readSnapshot, reloadLocal, install } = content;
  const sourceCourses = content.snapshot.activeCourses;
  const sourceAvailableCourses = content.snapshot.allCourses;
  const {
    data,
    setData,
    loadState,
    loadFailure,
    retryRead,
    saveState,
    conflict,
    retrySave,
    saveChanges: persistChanges,
    saveScopedChanges,
    adoptSavedRecords,
    saveReadingProgress,
    readData,
    readSaveState,
    saveError,
    conflicts,
    resolveConflict,
  } = useLocalData(sourceAvailableCourses);
  const checkpointChecked = useRef(false);
  useLayoutEffect(() => {
    if (checkpointChecked.current || loadState !== "ready") return;
    checkpointChecked.current = true;
    if (
      reloadCheckpoint.value?.storeId &&
      reloadCheckpoint.value.storeId !== appStorage.currentStoreId()
    ) {
      // 恢复备份或更换目录后，旧窗口输入不能进入新的用户数据。
      setChatDraftEdits({});
      clearReloadCheckpoint();
    }
  }, [loadState, reloadCheckpoint.value, data]);
  const savedChatDrafts = data?.drafts;
  const chatDrafts = useMemo(
    () => ({ ...savedChatDrafts, ...chatDraftEdits }),
    [savedChatDrafts, chatDraftEdits],
  );
  useEffect(() => {
    // 提交其他修改时，正在输入的草稿先留在窗口；写入工作副本后统一从工作副本读取。
    setChatDraftEdits((current) => {
      const confirmed = Object.keys(current).filter((key) =>
        dataEqual(
          conversationDraft(savedChatDrafts?.[key]),
          conversationDraft(current[key]),
        ),
      );
      if (!confirmed.length) return current;
      const next = { ...current };
      for (const key of confirmed) delete next[key];
      return next;
    });
  }, [savedChatDrafts]);
  // 内容服务地址是运行时设置：内容接口在数据加载前就已经创建，这里把设置同步过去。
  const configuredContentServiceUrl = data?.settings.contentServiceUrl;
  useEffect(() => {
    setContentServiceUrl(configuredContentServiceUrl);
  }, [configuredContentServiceUrl]);
  const [conversationLimitOpen, setConversationLimitOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const saveChanges = useCallback(
    async (change: (previous: AppData) => AppData) => {
      try {
        return await persistChanges((previous) => {
          const next = change(previous);
          requireConversationLimits(previous.conversations, next.conversations);
          return next;
        });
      } catch (error) {
        if (isConversationLimitError(error)) setConversationLimitOpen(true);
        throw error;
      }
    },
    [persistChanges],
  );
  const readSubjects = useCallback(() => {
    const current = readData();
    if (!current) throw new Error("学科目录尚未读取完成，请稍后重试。");
    return createSubjectDirectory(sourceCourses, current.subjects);
  }, [sourceCourses, readData]);
  const materials = useMaterials(readSubjects);
  const materialsRef = useRef(materials);
  materialsRef.current = materials;
  const teachingSkills = useTeachingSkills(data, saveChanges);
  const updateRefreshStarted = useRef(false);
  const officialSaveState = useRef(readSaveState);
  officialSaveState.current = readSaveState;
  const officialCatalog = useRef({
    remote: content.remote,
    updates: content.updates,
  });
  officialCatalog.current = {
    remote: content.remote,
    updates: content.updates,
  };
  const readOfficialLibrary = useCallback(
    () =>
      new OfficialLibrary(
        readSnapshot(),
        {
          subjects: readData()?.subjects,
          materials: materialsRef.current.readItems(),
        },
        officialCatalog.current.remote,
        officialCatalog.current.updates,
      ),
    [readSnapshot, readData],
  );
  const officialService = useMemo(
    () =>
      new OfficialLibraryService({
        read: readOfficialLibrary,
        refresh: async () => {
          if (
            !(await dataRefresh.refresh(
              ["records", "content", "materials"],
              true,
            ))
          )
            throw new Error("未能读取最新资料状态，请确认本机服务可用后重试。");
          if (officialSaveState.current() === "error")
            throw new Error("还有未保存的用户数据，请先处理。");
        },
        load: reloadLocal,
        install,
      }),
    [readOfficialLibrary, reloadLocal, install],
  );
  const officialOperation = useSyncExternalStore(
    officialService.subscribe,
    officialService.snapshot,
    officialService.snapshot,
  );
  const officialLibrary = useMemo(
    () =>
      new OfficialLibrary(
        content.snapshot,
        {
          subjects: data?.subjects,
          subjectOrder,
          materials: materials.items,
        },
        content.remote,
        content.updates,
      ),
    [
      content.snapshot,
      data?.subjects,
      subjectOrder,
      materials.items,
      content.remote,
      content.updates,
    ],
  );
  const progressRestored = useRef(false);
  useEffect(() => {
    void removeStoredFormDrafts().catch((error) =>
      logError("Failed to remove obsolete form drafts.", error),
    );
  }, []);
  useEffect(() => {
    if (loadState !== "ready" || !data || progressRestored.current) return;
    progressRestored.current = true;
    if (data.readingProgress) restoreProgress(data.readingProgress);
  }, [data, loadState, restoreProgress]);
  const hasData = !!data;
  useEffect(() => {
    if (!hasData || !progressRestored.current) return;
    // 滚动位置合并保存，避免每个滚动事件都写一次数据库。
    const timer = window.setTimeout(() => {
      const progress = {
        positions: readingState.positions,
        documents: readingState.documents,
      };
      void saveReadingProgress(progress).catch((error: unknown) =>
        reportFailure("保存阅读位置", error),
      );
    }, 400);
    return () => window.clearTimeout(timer);
  }, [
    hasData,
    readingState.positions,
    readingState.documents,
    saveReadingProgress,
  ]);
  useEffect(() => {
    if (!reloadCheckpoint.value || updateRefreshStarted.current) return;
    if (loadState === "loading") return;
    updateRefreshStarted.current = true;
    void refreshAfterApplicationUpdate({
      loadState,
      retryRead,
      refresh: () => dataRefresh.refresh(undefined, true),
    })
      .catch((error: unknown) =>
        logError("Failed to refresh data after the application update.", error),
      )
      .finally(clearReloadCheckpoint);
  }, [loadState, reloadCheckpoint.value, retryRead]);
  const subjectDirectory = officialLibrary.directory;
  const subjects = subjectDirectory.active;
  const availableCourses = useMemo(
    () =>
      sourceAvailableCourses.map((item) => ({
        ...item,
        title: subjectDirectory.byId.get(item.id)?.title ?? item.title,
        textbooks: item.textbooks.map((book) => ({
          ...book,
          title:
            officialLibrary.entries.find(
              (entry) => entry.id === `${item.id}:textbooks:${book.id}`,
            )?.title ?? book.title,
        })),
      })),
    [sourceAvailableCourses, subjectDirectory, officialLibrary],
  );

  const relationConversations = data?.conversations;
  const relationNotes = data?.noteLibrary;
  const relations = useMemo(
    () =>
      new LearningRelations(
        {
          conversations: relationConversations ?? [],
          noteLibrary: relationNotes,
        },
        sourceAvailableCourses,
        materials.items,
        officialLibrary,
      ),
    [
      relationConversations,
      relationNotes,
      sourceAvailableCourses,
      materials.items,
      officialLibrary,
    ],
  );
  const [selectionNote, setSelectionNote] = useState<{
    id: string;
    reference: ReadingReference;
    initialContent?: string;
  } | null>(null);
  const [messageFocus, setMessageFocus] = useState<
    { id: string; request: number; conversationId: string } | undefined
  >();
  const [noteEditor, setNoteEditor] = useState<NoteEditorTarget | null>(null);
  const [subjectAction, setSubjectAction] = useState<SubjectAction | null>(
    null,
  );
  const [view, setView] = useState<View>("conversations");
  const [readerHomes, setReaderHomes] = useState<
    Partial<Record<"library" | "notes" | "teaching", boolean>>
  >({});
  function setReaderHome(
    workspace: "library" | "notes" | "teaching",
    visible: boolean,
  ) {
    setReaderHomes((previous) =>
      previous[workspace] === visible
        ? previous
        : { ...previous, [workspace]: visible },
    );
  }
  const isResearchView = view === "teaching";
  const isRobotView = view === "robots";
  const [robotSection, setRobotSection] =
    useState<RobotWorkspaceSection>("robots");
  const [requestedRobotId, setEditorRobotId] = useState<string | null>(null);
  const skillEditor = useSkillWorkspace(data, updateData);
  const skillConfirmation = useSkillChangeConfirmation();
  const [robotChatScope, setRobotChatScope] =
    useState<ConversationScope>("robot:workspace");
  const editingSkills = isRobotView && robotSection === "skills";
  const isNotesView = view === "notes";
  const research = researchWorkspace(data);
  const composerSkillContext = isResearchView ? research.context : undefined;
  const researchSource = isResearchView ? research.source : null;
  const [libraryScope, setLibraryScope] = useState<LibraryScope>({
    courseId: "calculus",
    kind: "textbooks",
  });
  const chatTabs = useConversationTabs(
    reloadCheckpoint.value?.conversationId ?? null,
  );
  const documentTabs = useOpenTabs<MaterialLocation>(readingDocumentKey);
  const researchTabs = useOpenTabs<MaterialLocation>(readingDocumentKey);
  const noteTabs = useOpenTabs(noteTabKey);
  const [selectedNotebookId, setSelectedNotebookId] = useNotebookSelection();
  const noteEdit = useNoteDraft(
    async (draft) => {
      const { id, title, content } = draft;
      if (draft.kind === "new") {
        const saved = await saveChanges((previous) =>
          createNote(
            previous,
            {
              title,
              content,
              notebookId: unclassifiedNotebookId,
              destination: draft.destination,
            },
            null,
            null,
            id,
          ),
        );
        setSelectedNotebookId(
          saved.noteLibrary!.notes.find((note) => note.id === id)!.notebookId,
        );
      } else {
        const revision = readData()?.noteLibrary?.notes.find(
          (item) => item.id === id,
        )?.revision;
        draft.guard.check(revision);
        await saveChanges((previous) =>
          editNote(previous, id, { title, content }, revision!),
        );
      }
      showSaved("笔记已保存");
    },
    (id) => {
      noteTabs.close(id);
    },
  );
  const [editNotebookDestination, setEditNotebookDestination] = useState(false);
  const [notePositions] = useState(() => new Map<string, number>());
  const [researchSubject, setResearchSubject] = useState<string | null>(
    "calculus",
  );
  const [notePickerOpen, setNotePickerOpen] = useState(false);
  const [pdfDraftKey, setPdfDraftKey] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerSubject, setPickerSubject] = useState<string | null>(null);
  const [activeRobotId, setActiveRobotId] = useState<string | null>(null);
  // 切换当前对话会重建聊天栏，下拉列表的展开状态留在工作区。
  const [chatTabMenu, setChatTabMenu] = useState<{
    view: View;
    scope: ConversationScope;
  } | null>(null);
  const chatTabMenuList = useRef<HTMLDivElement>(null);
  const [robotAiPicker, setRobotAiPicker] = useState<{
    view: View;
    scope: ConversationScope;
    tabId: string | null;
    target: RobotAiTarget | null;
  } | null>(null);
  const [robotDrafts, setRobotDrafts] = useState<Record<string, Robot>>({});
  const hasRobotChanges = Object.values(robotDrafts).some((draft) => {
    const saved = data?.robots.find((robot) => robot.id === draft.id);
    return !saved || isRobotModified(saved, draft);
  });
  const unsavedFormCount = useSyncExternalStore(
    unsavedForms.subscribe,
    unsavedForms.snapshot,
  );
  const submitting = useRef(false);
  const [submittingQuestion, setSubmittingQuestion] = useState(false);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const focusAfterFirstSend = useRef<string | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<{
    draftKey: string;
    message: Message;
  } | null>(null);
  const savingConversationAi = useRef(new Set<string>());
  const sending = useRef<{ id: string; result: Promise<void> } | null>(null);
  const [draftWrites] = useState(() => new DraftWrites());
  useEffect(() => () => draftWrites.close(), [draftWrites]);
  const closing = useRef(new Set<string>());
  const [closingTabs, setClosingTabs] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // 尚未提交本机事务的编号无需通过恢复接口查询。
  const launchingTurns = useRef(new Set<string>());
  function reportFailure(label: string, error: unknown) {
    const operation = operations.start({ key: `workspace:${label}`, label });
    operations.finish(
      operation,
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  const checkingService = useRef(false);
  const dismissedServiceChange = useRef("");
  const [pendingSwitch, setPendingSwitch] = useState<ConversationSwitch | null>(
    null,
  );
  const ai = useAiService(
    (change) => setData((previous) => (previous ? change(previous) : previous)),
    async (turn) => {
      const isConfirmed = () => {
        const saved = readData()
          ?.conversations.find(({ id }) => id === turn.conversationId)
          ?.turns.find(({ id }) => id === turn.id);
        return (
          saved?.snapshot &&
          (turn.status === "running" ||
            (saved.status !== "running" && saved.revision >= turn.revision))
        );
      };
      if (isConfirmed()) return;
      adoptSavedRecords(
        await appStorage.readExecution(turn.conversationId, turn.id),
      );
      if (!isConfirmed()) throw new Error("本轮结果尚未写入对话，请重新读取。");
    },
  );
  const refreshAiSettings = ai.refresh;
  const restoreAiConversation = ai.restore;
  const rawSelection = data?.selection;
  const resolvedSelection = rawSelection;
  const quoteKey = researchSource
    ? "materialId" in researchSource
      ? locationKey(researchSource)
      : readingKey(researchSource)
    : view === "materials" && data?.materialSelection
      ? locationKey(data.materialSelection)
      : view === "reading" && data?.selection
        ? readingKey(resolvedSelection!)
        : "";
  const documentKey = researchSource
    ? readingDocumentKey(researchSource)
    : view === "materials" && data?.materialSelection
      ? readingDocumentKey(data.materialSelection)
      : view === "reading" && data?.selection
        ? readingDocumentKey(data.selection)
        : "";
  const readingPosition =
    readingState.positions[quoteKey] ?? emptyReadingPosition();
  const setReadingZoom = useCallback(
    (zoom: number) =>
      updateDocument(documentKey, (previous) => ({ ...previous, zoom })),
    [documentKey, updateDocument],
  );
  const setReadingContinuous = useCallback(
    (continuous: boolean) =>
      updateDocument(documentKey, (previous) => ({ ...previous, continuous })),
    [documentKey, updateDocument],
  );
  const savePdfScroll = useCallback(
    (location: LearningLocation, scroll: ReadingScroll) => {
      const key =
        "materialId" in location ? locationKey(location) : readingKey(location);
      updatePosition(key, (previous) =>
        previous.scroll.top === scroll.top &&
        previous.scroll.left === scroll.left
          ? previous
          : { ...previous, scroll },
      );
    },
    [updatePosition],
  );
  useEffect(() => {
    const location =
      researchSource ??
      (view === "materials"
        ? data?.materialSelection
        : view === "reading"
          ? data?.selection
          : null);
    if (location) rememberLocation(location);
  }, [
    view,
    data?.materialSelection,
    data?.selection,
    rememberLocation,
    researchSource,
  ]);

  const subjectMaterial = view === "materials" ? data?.materialSelection : null;
  const inReader = view === "reading" || !!subjectMaterial;
  const subjectList =
    view === "library" || (view === "materials" && !subjectMaterial);
  const pdfWorkspace = subjectMaterial?.pageNumber !== undefined;
  const subjectHome = inReader && !!readerHomes.library;
  const researchHome = isResearchView && !!readerHomes.teaching;
  const readingHome = subjectHome || researchHome;
  // 从列表打开资料时继续当前草稿，也能找回早期按资料保存的草稿。
  const activePdfDraftKey =
    pdfDraftKey ??
    (hasConversationDraft(conversationDraft(chatDrafts[subjectListDraftKey]))
      ? subjectListDraftKey
      : null);
  const activePdf = pdfWorkspace ? subjectMaterial : null;
  const workspaceMaterial = researchSource
    ? toMaterialLocation(researchSource)
    : activePdf;
  const pdfVersion = useMaterialVersion(materials.items, workspaceMaterial);
  const { open: rememberResearchTab } = researchTabs;
  useEffect(() => {
    if (researchSource) rememberResearchTab(toMaterialLocation(researchSource));
  }, [researchSource, rememberResearchTab]);
  const tabbedMaterials = pdfWorkspace || isResearchView;
  const storedConversations = data?.conversations;
  const chatScope: ConversationScope = isRobotView
    ? robotChatScope
    : isResearchView
      ? "research"
      : isNotesView
        ? "notes"
        : pdfWorkspace || subjectList
          ? "pdf"
          : inReader
            ? "pdf"
            : "conversations";
  const { open: openChatTab, state: chatWorkspaceTabs } = chatTabs;
  const savedResearchConversationId = data?.questionResearch?.conversationId;
  useEffect(() => {
    // 本窗口已有页签选择（包括主动关完）时尊重该选择；新窗口才恢复持久化关联。
    if (!storedConversations || chatWorkspaceTabs[chatScope]) return;
    const recent =
      chatScope === "robot:workspace"
        ? restoreRobotWorkspaceChat(storedConversations)
        : chatScope === "research"
          ? restoreResearchConversation(
              storedConversations,
              savedResearchConversationId,
            )
          : undefined;
    if (recent) openChatTab(chatScope, recent.id);
  }, [
    storedConversations,
    savedResearchConversationId,
    chatWorkspaceTabs,
    chatScope,
    openChatTab,
  ]);
  const chatTabSet = chatTabs.state[chatScope] ?? emptyConversationTabs;
  const pendingTabs = chatTabs.pending;
  const { items: conversationTabs, active: currentTab } = useMemo(
    () =>
      availableConversationTabs(
        chatTabSet,
        storedConversations ?? [],
        pendingTabs,
      ),
    [chatTabSet, storedConversations, pendingTabs],
  );
  const chatTabMenuOpen =
    conversationTabs.length > 0 &&
    chatTabMenu?.view === view &&
    chatTabMenu.scope === chatScope;
  useEffect(() => {
    if (chatTabMenu && !chatTabMenuOpen) setChatTabMenu(null);
  }, [chatTabMenu, chatTabMenuOpen]);
  const activeCandidate = currentTab ? pendingTabs[currentTab.id] : undefined;
  const currentPending =
    activeCandidate?.conversation === currentTab ? activeCandidate : undefined;
  const currentConversation = currentPending ? undefined : currentTab;
  const currentConversationId = currentConversation?.id ?? null;
  useLayoutEffect(() => {
    const target = focusAfterFirstSend.current;
    if (!target) return;
    focusAfterFirstSend.current = null;
    if (
      currentConversationId === target &&
      document.activeElement === document.body
    )
      composerInput.current?.focus({ preventScroll: true });
  }, [currentConversationId]);
  const confirmQueuedService = useCallback(
    (plan: ServicePlan, resume: () => Promise<unknown>) => {
      dismissedServiceChange.current = JSON.stringify([
        currentConversationId,
        plan,
      ]);
      setPendingSwitch({
        kind: "send",
        plan,
        confirm: async () => {
          if (!currentConversationId) return;
          await servicePlan(currentConversationId, undefined, plan);
          await resume();
        },
      });
    },
    [currentConversationId],
  );
  const sendQueue = useSendQueue(
    currentConversationId,
    currentConversation?.turns.some((turn) => turn.status === "running") ??
      false,
    restoreAiConversation,
    adoptSavedRecords,
    confirmQueuedService,
  );
  const waitingService = sendQueue.serviceChange;
  useEffect(() => {
    if (!waitingService || !currentConversationId || pendingSwitch) return;
    const key = JSON.stringify([currentConversationId, waitingService]);
    if (dismissedServiceChange.current === key) return;
    confirmQueuedService(waitingService, sendQueue.resume);
  }, [
    waitingService,
    currentConversationId,
    pendingSwitch,
    sendQueue,
    confirmQueuedService,
  ]);

  useEffect(() => {
    // 页面和对话切换时读取共享配置，生成仍由应用层的订阅管理。
    void refreshAiSettings();
  }, [view, currentConversationId, refreshAiSettings]);
  const emptyReferenceKey = isResearchView
    ? "question-research"
    : isNotesView
      ? "notes"
      : view === "materials" ||
          (view === "reading" && data?.selection.kind === "textbooks")
        ? documentKey
        : quoteKey;
  const emptyDraftKey = isRobotView
    ? chatScope
    : chatScope === "pdf"
      ? (activePdfDraftKey ??
        (pdfWorkspace ? documentKey : subjectListDraftKey))
      : isResearchView || isNotesView || inReader
        ? emptyReferenceKey
        : "ordinary-chat";
  const chatDraftKey = currentTab
    ? conversationDraftKey(currentTab.id)
    : emptyDraftKey;
  const draft =
    currentPending?.draft ?? conversationDraft(chatDrafts[chatDraftKey]);
  const draftReferences = draft.references;
  const effectiveSkillContext =
    draft.research !== undefined
      ? (draft.research ?? undefined)
      : (composerSkillContext ??
        (!isResearchView ? currentTab?.research : undefined));
  const currentDraftState = useRef({ key: chatDraftKey, draft });
  currentDraftState.current = { key: chatDraftKey, draft };

  async function takeQueuedMessage(item: Parameters<typeof sendQueue.take>[0]) {
    const key = chatDraftKey;
    await draftWrites.settle(key);
    if (
      currentDraftState.current.key !== key ||
      !dataEqual(currentDraftState.current.draft, draft)
    )
      throw new Error("草稿或对话已改变，请重新取回消息。");
    const previous = { ...draft, research: effectiveSkillContext ?? null };
    await saveScopedChanges((data) =>
      storeConversationDraft(data, key, previous),
    );
    if (currentDraftState.current.key !== key)
      throw new Error("对话已切换，请返回原对话取回消息。");
    const changes = await sendQueue.take(item, previous);
    const saved = changes.find(
      (change) => change.kind === "drafts" && change.id === key,
    )?.after?.value as ConversationDraft | undefined;
    if (saved) setChatDraftEdits((current) => ({ ...current, [key]: saved }));
  }

  function editChatDraft(next: ConversationDraft) {
    if (
      currentTab &&
      (closing.current.has(currentTab.id) ||
        sending.current?.id === currentTab.id)
    )
      return;
    if (currentPending) {
      chatTabs.edit(currentPending.conversation.id, {
        draft: next,
        conversation: currentComposerContext(currentPending.conversation),
      });
      return;
    }
    setChatDraftEdits((previous) => ({ ...previous, [chatDraftKey]: next }));
    draftWrites.schedule(chatDraftKey, async (draftWriteId) => {
      await saveScopedChanges(
        (previous) => storeConversationDraft(previous, chatDraftKey, next),
        { draftWriteId },
      ).catch((error: unknown) => reportFailure("保存对话草稿", error));
    });
  }
  function addReference(reference: ReadingReference) {
    if (currentConversation?.status === "archived")
      throw new Error("请先将对话移回进行中，再添加引用。");
    const references = appendReference(
      draftReferences,
      reference,
      crypto.randomUUID(),
    );
    if (references !== draftReferences) editChatDraft({ ...draft, references });
  }
  const restoreConversationId = currentConversation?.id ?? null;
  const pendingAiIds =
    currentConversation?.turns
      ?.filter((turn) => turn.status === "running")
      .map((turn) => turn.id)
      .join(",") ?? "";
  useEffect(() => {
    if (restoreConversationId)
      void restoreAiConversation(
        restoreConversationId,
        pendingAiIds
          ? pendingAiIds
              .split(",")
              .filter((id) => !launchingTurns.current.has(id))
          : [],
      );
  }, [restoreConversationId, pendingAiIds, restoreAiConversation]);
  const hasOperationFailures = useOperationAttention();
  const refresh = useDataRefresh();
  const recordLoadError = loadFailure ?? storageStatus.loadFailure;
  const needsAttention =
    hasOperationFailures ||
    !!recordLoadError ||
    !!content.loadError ||
    conflict;
  const [recommendationsExpanded, setRecommendationsExpanded] = useState(false);

  const appearance = data?.settings.appearance;
  const themeId = data?.settings.themeId;
  useEffect(() => {
    if (appearance) applyTheme(appearance, findTheme(themeId));
  }, [appearance, themeId]);

  function updateData(change: (previous: AppData) => AppData) {
    setData((previous) => (previous ? change(previous) : previous));
  }

  const unloadSnapshot = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    unloadSnapshot.current = () => {
      if (loadState !== "ready") return;
      try {
        saveReloadCheckpoint({
          schemaVersion: 1,
          storeId: appStorage.currentStoreId(),
          conversationId: currentConversation?.id ?? null,
          drafts: chatDraftEdits,
          reading: { ...readingState, references: {} },
        });
      } catch (error) {
        logError(
          "Failed to retain unsaved inputs before leaving the page.",
          error,
        );
      }
      draftWrites.flushAll();
    };
  });
  useEffect(() => {
    const retain = () => unloadSnapshot.current?.();
    window.addEventListener("pagehide", retain);
    return () => window.removeEventListener("pagehide", retain);
  }, []);

  if (!data) return null;

  const selection = resolvedSelection!;
  const currentRobotId =
    currentTab?.robotId ?? activeRobotId ?? data.defaultRobotId;
  const currentRobot =
    data.robots.find((item) => item.id === currentRobotId) ??
    (currentTab
      ? undefined
      : data.robots.find((item) => item.id === data.defaultRobotId));
  const pickerTabId = currentTab?.id ?? null;
  const visibleRobotPicker =
    robotAiPicker?.view === view &&
    robotAiPicker.scope === chatScope &&
    robotAiPicker.tabId === pickerTabId
      ? robotAiPicker
      : null;
  const robotAiTarget = visibleRobotPicker?.target ?? null;
  let canApplyRobotAi = false;
  if (
    robotAiTarget?.action === "use" &&
    currentTab &&
    currentRobot?.id === robotAiTarget.robotId
  ) {
    const currentAi = resolveConversationAi(
      currentTab,
      currentRobot,
      ai.settings,
    );
    const robotAi = resolveDefaults(currentRobot.aiDefaults, ai.settings);
    canApplyRobotAi =
      currentAi.connectionId !== robotAi.connectionId ||
      currentAi.model !== robotAi.model ||
      currentAi.reasoningEffort !== robotAi.reasoningEffort;
  }
  const noteLibrary = data.noteLibrary!;
  const openedNotes = noteTabs.items.flatMap((id) => {
    const saved = noteLibrary.notes.find((entry) => entry.id === id);
    if (saved) return [{ id, title: saved.title }];
    return noteEdit.draft?.id === id
      ? [{ id, title: noteEdit.draft.title.trim() || "未命名笔记" }]
      : [];
  });
  const activeNoteTab =
    openedNotes.find((item) => item.id === noteTabs.activeKey) ??
    openedNotes[0];
  const noteTab = readerHomes.notes ? undefined : activeNoteTab;
  const note = noteLibrary.notes.find((item) => item.id === noteTab?.id);
  const noteDraft =
    noteEdit.draft?.id === noteTab?.id ? noteEdit.draft : undefined;
  let missingNotebook = false;
  if (noteDraft?.kind === "new" && noteDraft.error) {
    try {
      validateNoteDestination(noteLibrary, noteDraft.destination);
    } catch {
      missingNotebook = true;
    }
  }
  const editorMaterial = noteEditor?.source
    ? relations.material(noteEditor.source)
    : null;
  function openNote(id: string, conversationId?: string) {
    setNotePickerOpen(false);
    if (isNotesView && id === noteTab?.id) {
      if (conversationId) showNote(id, conversationId);
    } else noteEdit.requestExit("switch", () => showNote(id, conversationId));
  }
  function showNote(id: string, conversationId?: string) {
    const latest = readData() ?? data!;
    const saved = latest.noteLibrary?.notes.find((note) => note.id === id);
    if (!saved) {
      reportFailure("打开笔记", "笔记已删除，请选择其他笔记。");
      return;
    }
    noteTabs.open(id);
    setReaderHome("notes", false);
    setSelectedNotebookId(saved.notebookId);
    if (conversationId) chatTabs.open("notes", conversationId);
    setView("notes");
  }
  function closeNoteTab(id: string) {
    if (noteEdit.draft?.id === id) {
      noteEdit.requestExit("close", (discardedId) => {
        if (discardedId !== id) noteTabs.close(id, activeNoteTab?.id);
      });
    } else noteTabs.close(id, activeNoteTab?.id);
  }
  function startIndependentNote(destination: NoteDestination) {
    setNotePickerOpen(false);
    noteEdit.requestExit("switch", () => {
      const id = `note-${crypto.randomUUID()}`;
      noteEdit.beginCreation(id, destination);
      noteTabs.open(id);
      setReaderHome("notes", false);
    });
  }
  function leaveNoteReader(proceed: () => void) {
    if (isNotesView) noteEdit.requestExit("leave", proceed);
    else proceed();
  }
  function openNoteSource(source: LearningLocation) {
    leaveNoteReader(() => selectMaterial(toMaterialLocation(source)));
  }
  function startNote(source: LearningLocation) {
    setNoteEditor({
      id: `note-${crypto.randomUUID()}`,
      source: structuredClone(source),
    });
  }
  const readerLocation =
    workspaceMaterial ??
    (view === "reading"
      ? toMaterialLocation(selection)
      : (subjectMaterial ?? null));

  function openMaterialConversation(item: Conversation) {
    // 同类对话留在当前阅读栏；教研会话只在教研室恢复技能。
    if (
      item.status === "active" &&
      tabbedMaterials &&
      (isResearchView
        ? item.research?.kind === "question-research"
        : !item.research)
    )
      selectConversationTab(item);
    else openConversation(item, item.status === "active" && !isResearchView);
  }
  // 对话页与阅读页共用明确的页码，不推断旧章节位置。
  const linkedLocation = readingHome
    ? { selection: null, material: null }
    : isResearchView
      ? {
          selection:
            researchSource && !("materialId" in researchSource)
              ? researchSource
              : null,
          material:
            researchSource && "materialId" in researchSource
              ? researchSource
              : null,
        }
      : view === "conversations" && currentConversation
        ? readingLocationForConversation(readingState, currentConversation)
        : {
            selection: view === "reading" ? selection : null,
            material: view === "materials" ? data.materialSelection : null,
          };
  const linkedReading =
    linkedLocation.material || linkedLocation.selection
      ? relations.material(linkedLocation.material ?? linkedLocation.selection!)
      : null;
  function selectConversationTab(conversation: Conversation) {
    chatTabs.open(chatScope, conversation.id);
    setActiveRobotId(conversation.robotId);
    if (isResearchView && conversation.research?.kind === "question-research")
      updateData((previous) =>
        restoreResearch(
          previous,
          conversation,
          researchSource,
          !pendingTabs[conversation.id],
        ),
      );
  }

  function closeConversationTabInWorkspace(id: string) {
    const result = chatTabs.close(
      chatScope,
      id,
      conversationTabs.map((item) => item.id),
      currentTab?.id ?? null,
    );
    if (isResearchView && result.closedActive) {
      const replacement = conversationTabs.find(
        (item) => item.id === result.activeId,
      );
      if (replacement?.research?.kind === "question-research")
        updateData((previous) =>
          restoreResearch(
            previous,
            replacement,
            researchSource,
            !pendingTabs[replacement.id],
          ),
        );
      else
        updateData((previous) =>
          changeResearch(previous, { conversationId: null }),
        );
    }
  }

  async function dismissConversationTab(id: string) {
    const pending = pendingTabs[id];
    if (!pending) {
      closeConversationTabInWorkspace(id);
      return true;
    }
    if (closing.current.has(id)) return false;
    if (savingConversationAi.current.has(id))
      throw new Error("AI 选择正在保存，请稍后关闭对话。");
    closing.current.add(id);
    setClosingTabs(new Set(closing.current));
    try {
      const activeSend = sending.current;
      if (activeSend?.id === id) await activeSend.result;
      else if (hasConversationDraft(pending.draft)) {
        const candidate =
          id === currentTab?.id
            ? currentComposerContext(pending.conversation)
            : pending.conversation;
        await saveScopedChanges((previous) =>
          saveUnsentConversation(previous, candidate, pending.draft),
        );
      }
      closeConversationTabInWorkspace(id);
      chatTabs.finish(id);
      return true;
    } catch (error) {
      if (isConversationLimitError(error)) return false;
      throw error;
    } finally {
      closing.current.delete(id);
      setClosingTabs(new Set(closing.current));
    }
  }

  const chatSelection =
    linkedReading && !("materialId" in linkedReading.source)
      ? linkedReading.source
      : null;
  const materialLocation =
    linkedReading && "materialId" in linkedReading.source
      ? linkedReading.source
      : null;
  const selectedMaterial = tabbedMaterials
    ? pdfVersion.material
    : materials.items.find((item) => item.id === materialLocation?.materialId);
  const contextDocumentKey = materialLocation
    ? readingDocumentKey(materialLocation)
    : "";
  const savedContextPages = readingState.contextPages[contextDocumentKey];
  const customizedContextPages =
    draftReferences.find(({ reference }) =>
      isPageReferenceFor(reference, materialLocation ?? undefined),
    )?.reference.pageNumbers ?? savedContextPages;
  const contextPages = materialLocation?.pageNumber
    ? (customizedContextPages ?? [materialLocation.pageNumber])
    : [];
  const materialList =
    subjectList || readingHome || (isResearchView && !researchSource);
  const noteList = isNotesView && !noteTab;
  const robotWorkspaceSwitch = (
    <RobotWorkspaceSwitch
      section={robotSection}
      onChange={(section) => {
        skillEditor.flush();
        setRobotSection(section);
      }}
    />
  );
  const showChat = view !== "content";
  async function manageConversation(
    id: string,
    change: ConversationChange,
    revision?: number,
  ) {
    const conversation = data!.conversations.find((item) => item.id === id);
    const binding = conversation ? activeSessionBinding(conversation) : null;
    await saveChanges((previous) =>
      updateConversation(previous, id, change, revision),
    );
    if (change.title !== undefined) {
      if (!binding?.externalSessionId) {
        return;
      }
      try {
        const result = await localAi.renameSession(id, change.title, binding);
        showSaved(
          result.status === "synced"
            ? "名称已保存，第三方会话已同步改名"
            : "名称已保存，当前服务不支持同步改名",
        );
      } catch (error) {
        throw new Error(
          `本地名称已保存。第三方同步失败：${error instanceof Error ? error.message : "请求失败。"}可再次保存重试。`,
          { cause: error },
        );
      }
    }
  }
  async function removeConversation(id: string) {
    for (const turn of Object.values(ai.turns))
      if (turn.conversationId === id && turn.status === "running")
        await ai.cancel(turn.id);
    await saveChanges((previous) => deleteConversation(previous, id));
    chatTabs.drop(id);
  }
  function reloadBlocker(
    currentSaveState: typeof saveState,
    formCount: number,
    questionPending: boolean,
  ) {
    if (
      (loadState === "ready" &&
        !storageStatus.loadFailure &&
        currentSaveState !== "saved") ||
      questionPending ||
      skillEditor.pendingInput
    )
      return currentSaveState === "saving" ||
        questionPending ||
        skillEditor.pendingInput
        ? "正在保存当前内容，请稍后再更新应用。"
        : conflict
          ? "记录存在修改冲突，请点击“处理修改冲突”。"
          : saveError || "用户数据未能保存，请点击下方“重试保存”。";
    if (hasRobotChanges)
      return "机器人配置尚未保存，请先保存或取消修改，再更新应用。";
    if (formCount > 0)
      return "表单内容尚未保存，请先保存或取消修改，再更新应用。";
    return "";
  }

  function prepareReload() {
    if (skillEditor.pendingInput) {
      skillEditor.flush();
      return false;
    }
    if (
      reloadBlocker(
        readSaveState(),
        unsavedForms.snapshot(),
        submitting.current,
      )
    )
      return false;
    saveReloadCheckpoint({
      schemaVersion: 1,
      storeId: appStorage.currentStoreId(),
      conversationId: currentConversation?.id ?? null,
      drafts: chatDrafts,
      reading: { ...readingState, references: {} },
    });
    return true;
  }
  const contextLabel = isNotesView
    ? note && !draftReferences.length
      ? `笔记 · ${note.title}`
      : null
    : linkedReading
      ? draftReferences.length
        ? "引用页码"
        : customizedContextPages?.length
          ? linkedReading.readingLabelForPages(customizedContextPages)
          : linkedReading.readingLabel
      : null;
  const contextPageSelection =
    materialLocation?.pageNumber &&
    selectedMaterial?.kind === "textbooks" &&
    selectedMaterial.version.pageCount
      ? {
          currentPage: materialLocation.pageNumber,
          pageCount: selectedMaterial.version.pageCount,
          pages: contextPages,
          customized: !!customizedContextPages?.length,
          onChange: (pages: number[] | null) => {
            if (pages) {
              const combined = mergePageSelection(
                customizedContextPages ?? [],
                pages,
              );
              addReference(linkedReading!.contextReference("", combined));
              if (savedContextPages)
                updateContextPages(contextDocumentKey, null);
            } else {
              editChatDraft({
                ...draft,
                references: draftReferences.filter(
                  ({ reference }) =>
                    !isPageReferenceFor(reference, materialLocation),
                ),
              });
              if (savedContextPages)
                updateContextPages(contextDocumentKey, null);
            }
          },
        }
      : undefined;

  function openPdf(location: MaterialLocation) {
    setReaderHome("library", false);
    setPdfDraftKey(
      (previous) =>
        previous ?? activePdfDraftKey ?? readingDocumentKey(location),
    );
    documentTabs.open(location);
    updateData((previous) => ({
      ...previous,
      materialSelection: { ...location },
    }));
    setView("materials");
  }

  function openResearchMaterial(location: MaterialLocation) {
    setReaderHome("teaching", false);
    researchTabs.open(location);
    updateData((previous) =>
      changeResearch(previous, { source: { ...location } }),
    );
  }

  const materialTabs = isResearchView ? researchTabs : documentTabs;
  const openWorkspaceMaterial = isResearchView ? openResearchMaterial : openPdf;

  function openPdfPicker() {
    const scope = readingHome
      ? isResearchView
        ? researchSubject
        : libraryScope.courseId
      : readerLocation
        ? scopeForMaterial(readerLocation, materials.items, subjectDirectory)
            .courseId
        : (subjectDirectory.active[0]?.id ?? null);
    setPickerSubject(scope);
    setPickerOpen(true);
  }

  function chooseMaterial(location: MaterialLocation) {
    const restored = restoreReadingLocation(readingState, location);
    if (isResearchView) openResearchMaterial(restored);
    else selectMaterial(restored);
    setPickerOpen(false);
  }

  function closePdf(key: string) {
    const activeKey = workspaceMaterial
      ? readingDocumentKey(workspaceMaterial)
      : undefined;
    const replacement = materialTabs.close(key, activeKey);
    if (replacement === undefined) return;
    const location = replacement
      ? restoreReadingLocation(readingState, replacement)
      : null;
    updateData((previous) =>
      isResearchView
        ? changeResearch(previous, { source: location })
        : { ...previous, materialSelection: location },
    );
    if (!isResearchView && !location) {
      setReaderHome("library", false);
      setView("library");
    }
  }

  function closeRemovedMaterial(item: Material) {
    const matches = (location: MaterialLocation) =>
      location.materialId === item.id;
    const librarySelection = data?.materialSelection;
    const researchSelection =
      research.source && isSupportedReadingLocation(research.source)
        ? toMaterialLocation(research.source)
        : null;
    const nextDocument = documentTabs.closeWhere(matches);
    const nextResearch = researchTabs.closeWhere(matches);
    const closeLibrary = !!librarySelection && matches(librarySelection);
    const closeResearch = !!researchSelection && matches(researchSelection);
    if (!closeLibrary && !closeResearch) return;
    const nextLocation = (replacement: MaterialLocation | null | undefined) =>
      replacement ? restoreReadingLocation(readingState, replacement) : null;
    updateData((previous) => {
      let next = previous;
      if (
        closeLibrary &&
        previous.materialSelection &&
        matches(previous.materialSelection)
      )
        next = { ...next, materialSelection: nextLocation(nextDocument) };
      const source = researchWorkspace(previous).source;
      if (
        closeResearch &&
        source &&
        isSupportedReadingLocation(source) &&
        matches(toMaterialLocation(source))
      )
        next = changeResearch(next, { source: nextLocation(nextResearch) });
      return next;
    });
    if (closeLibrary && !nextDocument && view === "materials") {
      setReaderHome("library", false);
      setView("library");
    }
  }

  function changePdfPage(next: MaterialLocation) {
    updateData((previous) =>
      previous.materialSelection &&
      readingDocumentKey(previous.materialSelection) ===
        readingDocumentKey(next)
        ? { ...previous, materialSelection: next }
        : previous,
    );
  }

  function selectMaterial(next: MaterialLocation, preferred?: Conversation) {
    if (preferred) chatTabs.open("pdf", preferred.id);
    openPdf(next);
  }

  function openMessageSource(source: MessageSource) {
    const original = data!.conversations.find(
      (item) => item.id === source.conversationId && item.status !== "deleted",
    );
    const message = original?.messages.find((item) =>
      source.messageIds.includes(item.id),
    );
    if (
      !original ||
      !message ||
      !source.messageIds.every((id) =>
        original.messages.some((item) => item.id === id),
      )
    ) {
      reportFailure("打开笔记的对话来源", "原对话或消息已删除，无法打开来源。");
      return;
    }
    leaveNoteReader(() => {
      showConversation(original);
      setMessageFocus({
        id: message.id,
        request: Date.now(),
        conversationId: original.id,
      });
    });
  }
  function openReference(reference: ReadingReference) {
    if (reference.note) {
      const target = noteLibrary.notes.find(
        (item) => item.id === reference.note!.noteId,
      );
      if (target)
        openNote(
          target.id,
          currentConversation?.status === "active"
            ? currentConversation.id
            : undefined,
        );
      else
        reportFailure(
          "打开引用笔记",
          "这篇笔记已删除，历史消息仍保留引用的内容。",
        );
      return;
    }
    if (reference.message) {
      openMessageSource(reference.message);
      return;
    }
    const location = reference.material ?? reference.selection;
    if (!location || !isSupportedReadingLocation(location)) {
      reportFailure("打开引用资料", UNSUPPORTED_READING_REFERENCE);
      return;
    }
    leaveNoteReader(() => {
      if (isResearchView) {
        openResearchMaterial(toMaterialLocation(location));
        return;
      }
      const material =
        reference.material ??
        (reference.selection && toMaterialLocation(reference.selection));
      if (material && material.pageNumber !== undefined) {
        if (!pdfWorkspace && currentConversation)
          chatTabs.open("pdf", currentConversation.id);
        openPdf(material);
        return;
      }
      selectMaterial(toMaterialLocation(location), currentConversation);
    });
  }

  function selectContent(next: ReadingSelection) {
    selectMaterial(toMaterialLocation(next));
  }

  async function createSubject(title: string): Promise<Subject> {
    const id = `subject-${crypto.randomUUID()}`;
    const saved = await saveChanges((previous) =>
      addSubject(previous, sourceCourses, title, id),
    );
    showSaved("学科已创建");
    return saved.subjects!.find((item) => item.id === id)!;
  }
  async function changeSubjectName(id: string, title: string) {
    await saveChanges((previous) =>
      renameSubject(previous, sourceCourses, id, title),
    );
    showSaved("学科名称已保存");
  }
  async function deleteSubject(id: string) {
    await saveChanges((previous) => removeSubject(previous, sourceCourses, id));
    await materials.refresh();
    if (libraryScope.courseId === id)
      setLibraryScope({ courseId: null, kind: "textbooks" });
    showSaved("学科已删除");
  }
  async function readOfficial(
    id: string,
    previous?: ReadingSelection,
    requireDownload = false,
  ) {
    try {
      const target = await officialService.read(id, previous, requireDownload);
      selectContent(restoreReadingLocation(readingState, target));
    } catch (error) {
      reportFailure("打开社区资料", error);
    }
  }

  function returnToList() {
    setReaderHome("library", false);
    const scope =
      view === "materials" && data!.materialSelection
        ? scopeForMaterial(
            data!.materialSelection,
            materials.items,
            subjectDirectory,
          )
        : officialLibrary.scopeForSelection(selection);
    if (!scope) {
      setView("content");
      return;
    }
    setLibraryScope(scope);
    setView("library");
  }

  function openConversation(
    conversation: Conversation,
    returnToReading = false,
  ) {
    if (returnToReading && conversation.noteId) {
      showConversation(conversation, true);
      return;
    }
    leaveNoteReader(() => showConversation(conversation, returnToReading));
  }

  function showConversation(
    conversation: Conversation,
    returnToReading = false,
  ) {
    // 用原编号重新读取当前记录，页面切换不复制或重建原会话。
    const latest = readData() ?? data!;
    const saved = latest.conversations.find(
      (item) => item.id === conversation.id,
    );
    if (
      !saved ||
      saved.status === "deleted" ||
      (returnToReading && saved.status !== "active")
    ) {
      reportFailure("返回对话", "此对话已删除或归档，请重新选择。");
      return;
    }
    const source = saved.material ?? saved.selection;
    if (returnToReading && source && !isSupportedReadingLocation(source)) {
      reportFailure("返回对话的阅读位置", UNSUPPORTED_READING_REFERENCE);
      return;
    }
    conversation = saved;
    if (returnToReading && conversation.noteId) {
      if (
        !latest.noteLibrary?.notes.some(
          (item) => item.id === conversation.noteId,
        )
      ) {
        reportFailure("返回笔记", "原笔记已删除，仍可查看对话记录。");
        return;
      }
      openNote(conversation.noteId, conversation.id);
      return;
    }
    if (
      returnToReading &&
      conversation.research &&
      conversation.research.kind !== "question-research"
    ) {
      const { skillId, kind } = conversation.research;
      if (!getSkillDraft(latest, skillId)) {
        reportFailure("返回技能", "原技能已删除，仍可在对话列表查看这段对话。");
        return;
      }
      setRobotSection("skills");
      skillEditor.select(skillId);
      setRobotChatScope(skillDialogueScope(skillId, kind));
      chatTabs.open(skillDialogueScope(skillId, kind), conversation.id);
      setActiveRobotId(conversation.robotId);
      setView("robots");
      return;
    }
    if (
      returnToReading &&
      conversation.research?.kind === "question-research"
    ) {
      const location = readingLocationForConversation(
        readingState,
        conversation,
      );
      const source = location.material ?? location.selection ?? null;
      setReaderHome("teaching", false);
      if (source) researchTabs.open(toMaterialLocation(source));
      updateData((previous) =>
        previous.questionResearch?.conversationId === conversation.id
          ? changeResearch(previous, { source })
          : restoreResearch(previous, conversation, source),
      );
      chatTabs.open("research", conversation.id);
      setActiveRobotId(conversation.robotId);
      setView("teaching");
      return;
    }
    if (returnToReading) {
      const location = readingLocationForConversation(
        readingState,
        conversation,
      );
      const source = location.material ?? location.selection;
      if (source) {
        const target = toMaterialLocation(source);
        selectMaterial(target, conversation);
        return;
      }
    }
    chatTabs.open("conversations", conversation.id);
    setActiveRobotId(conversation.robotId);
    setView("conversations");
  }

  function currentComposerContext(conversation: Conversation): Conversation {
    return {
      ...conversation,
      ...(materialLocation
        ? { material: { ...materialLocation }, selection: null }
        : {}),
      ...(chatSelection
        ? { selection: { ...chatSelection }, material: undefined }
        : {}),
      ...(isNotesView && note ? { noteId: note.id } : {}),
      ...(isRobotView || isResearchView
        ? {
            research:
              conversation.research ??
              (effectiveSkillContext
                ? structuredClone(effectiveSkillContext)
                : undefined),
          }
        : {}),
    };
  }

  function newConversation(
    robot?: Robot,
    origin: "list" | "chat" | "teacher-switch" = "list",
    destination?: {
      scope: ConversationScope;
      research?: NonNullable<Conversation["research"]>;
    },
  ) {
    const keepContext = origin !== "list";
    const latest = readData() ?? data!;
    const id = robot?.id ?? latest.defaultRobotId;
    const selected = latest.robots.find((item) => item.id === id);
    if (!selected) throw new Error("请先选择可用的机器人。");
    const candidate = createConversation(
      {
        ...latest,
        conversations: [
          ...latest.conversations,
          ...Object.values(pendingTabs).map((tab) => tab.conversation),
        ],
      },
      null,
      selected.id,
      ai.settings,
      origin === "teacher-switch" ? "teacher-switch" : "new",
      origin === "teacher-switch" ? (currentConversation?.id ?? null) : null,
    );
    if (keepContext && currentConversation?.research)
      candidate.research = structuredClone(currentConversation.research);
    chatTabs.begin(
      destination?.scope ?? (keepContext ? chatScope : "conversations"),
      destination
        ? {
            ...candidate,
            research: destination.research
              ? structuredClone(destination.research)
              : undefined,
          }
        : keepContext
          ? currentComposerContext(candidate)
          : candidate,
    );
    if (keepContext && isResearchView && research.conversationId)
      updateData((previous) =>
        changeResearch(previous, { conversationId: null }),
      );
    setActiveRobotId(selected.id);
    if (!keepContext) setView("conversations");
    return candidate.id;
  }

  async function startSkillTrial() {
    if (!skillEditor.id || !skillEditor.draft || !skillEditor.canTry)
      throw new Error("请先填写技能名称、技能指令和输出模板。");
    const context = skillDialogueContext(
      skillEditor.id,
      skillEditor.draft,
      "skill-trial",
      skillEditor.saved,
    );
    await skillConfirmation.attach(currentTab, async (fresh) => {
      if (fresh) {
        await draftWrites.settle(chatDraftKey);
        const id = newConversation(currentRobot, "chat", {
          scope: chatScope,
          research: context,
        });
        chatTabs.edit(id, { draft: { ...draft, research: context } });
      } else if (effectiveSkillContext?.skillId !== context.skillId) {
        // 按钮只挂载当前技能；不查找旧测试对话、不重复挂载已选技能。
        editChatDraft({ ...draft, research: context });
      }
      if (currentTab && !fresh)
        skillConfirmation.acknowledge(currentTab, context);
      skillEditor.flush();
    });
  }

  async function requestNewConversation(origin: "list" | "chat") {
    try {
      newConversation(origin === "chat" ? currentRobot : undefined, origin);
    } catch (error) {
      if (!isConversationLimitError(error)) reportFailure("新建对话", error);
    }
  }

  function selectChatRobot(robot: Robot) {
    if (robot.id === currentRobot?.id) return pickerTabId;
    if (currentConversation) return newConversation(robot, "teacher-switch");
    if (currentPending) {
      if (savingConversationAi.current.has(currentPending.conversation.id))
        throw new Error("AI 选择正在保存，请稍后选择机器人。");
      chatTabs.edit(currentPending.conversation.id, {
        conversation: {
          ...currentPending.conversation,
          robotId: robot.id,
          robotIdentity: { id: robot.id, name: robot.name, icon: robot.icon },
          aiConfig: initialConversationAi(robot, ai.settings),
        },
      });
    } else setActiveRobotId(robot.id);
    return pickerTabId;
  }

  function changeRobotPickerOpen(open: boolean) {
    if (open) {
      void refreshAiSettings();
      setRobotAiPicker({
        view,
        scope: chatScope,
        tabId: pickerTabId,
        target: null,
      });
    } else {
      setRobotAiPicker((previous) =>
        previous === visibleRobotPicker ? null : previous,
      );
    }
  }

  function changeRobotPickerTarget(target: RobotAiTarget | null) {
    if (!target) {
      setRobotAiPicker((previous) =>
        previous && previous === visibleRobotPicker
          ? { ...previous, target: null }
          : previous,
      );
      return;
    }
    const robot = (readData() ?? data!).robots.find(
      ({ id }) => id === target.robotId,
    );
    if (!robot) return;
    try {
      const tabId =
        target.action === "use" ? selectChatRobot(robot) : pickerTabId;
      setRobotAiPicker({ view, scope: chatScope, tabId, target });
    } catch (error) {
      reportFailure("选择机器人", error);
    }
  }

  function sendQuestion(text: string) {
    const id = currentTab?.id;
    if (id && closing.current.has(id))
      return Promise.reject(new Error("对话正在保存，请稍后重试。"));
    const result = saveQuestion(text);
    if (!id || sending.current) return result;
    const operation = { id, result };
    sending.current = operation;
    return result.finally(() => {
      if (sending.current === operation) sending.current = null;
    });
  }

  async function saveQuestion(
    text: string,
    retryMessageId?: string,
    restartBinding?: SessionBinding,
  ) {
    if (!currentRobot) throw new Error("请先选择机器人。");
    let targetConversation = currentConversation;
    let newTarget: Conversation | undefined;
    const selectedContext = effectiveSkillContext;
    let taskContext = selectedContext;
    if (!retryMessageId && selectedContext?.skillId) {
      const id = selectedContext.skillId;
      const latestDraft =
        skillEditor.id === id
          ? skillEditor.draft
          : data
            ? getSkillDraft(data, id)
            : undefined;
      const skill = teachingSkills.items.find((item) => item.id === id);
      if (!latestDraft)
        throw new Error("引用的技能已不存在，请移除后重新选择技能。");
      {
        if (!canTrySkill(latestDraft))
          throw new Error(
            "请先填写技能名称、技能指令和输出模板，或移除技能后发送。",
          );
        const latest = skillDialogueContext(
          id,
          latestDraft,
          "skill-trial",
          skill,
        );
        taskContext = {
          ...selectedContext,
          skillTitle: latest.skillTitle,
          instructions: latest.instructions,
          template: latest.template,
        };
      }
      const choice = await skillConfirmation.choose(
        currentConversation,
        taskContext,
        (fresh) => {
          if (fresh) {
            newTarget = currentComposerContext(
              createConversation(data!, null, currentRobot.id, ai.settings),
            );
            targetConversation = undefined;
          }
        },
      );
      if (choice === null) return;
    }

    const sendingConversation = targetConversation;
    if (submitting.current) throw new Error("消息正在保存，请稍后重试。");
    if (currentTab && savingConversationAi.current.has(currentTab.id))
      throw new Error("AI 选择正在保存，请稍后提问。");
    if (sendingConversation?.status === "archived")
      throw new Error("对话已归档，请先移回进行中。");
    const generating = sendingConversation?.turns.some(
      (turn) => turn.status === "running",
    );
    if (retryMessageId && generating)
      throw new Error("此对话正在生成，请稍后重试。");
    const queued =
      !retryMessageId &&
      !!sendingConversation &&
      (generating || sendQueue.items.length > 0);
    if (checkingService.current)
      throw new Error("正在检查发送服务，请稍后重试。");
    let dispatchPlan: ServicePlan | undefined;
    let sendingSettings = ai.settings;
    checkingService.current = true;
    try {
      if (sendingConversation) {
        dispatchPlan = await servicePlan(sendingConversation.id);
        if (!queued && dispatchPlan.needsConfirmation) {
          const plan = dispatchPlan;
          const accepted = await new Promise<boolean>((resolve) => {
            setPendingSwitch({
              kind: "send",
              plan,
              cancel: () => resolve(false),
              confirm: async () => {
                await servicePlan(sendingConversation.id, undefined, plan);
                resolve(true);
              },
            });
          });
          if (!accepted) return;
        }
      }
      // 发送检查来自本机最新配置，确认弹窗之前的 React 闭包可能已过期。
      // 本轮选择、记录校验和请求构造必须使用同一份最新快照。
      sendingSettings = await ai.refreshOrThrow();
      if (!sendingSettings) throw new Error("读取连接设置失败，请重试。");
    } finally {
      checkingService.current = false;
    }
    const aiSelection =
      dispatchPlan?.selection ??
      initialConversationAi(currentRobot, sendingSettings);
    // 服务变化时使用服务重建流程；原服务丢失会话的重试只适用于同一服务。
    const expectedBinding =
      restartBinding?.connectionId === aiSelection.connectionId
        ? restartBinding
        : undefined;
    if (
      retryMessageId &&
      !expectedBinding &&
      sendingConversation &&
      !dispatchPlan?.change
    ) {
      const previous = sendingConversation.turns.find(
        (turn) =>
          turn.id ===
          sendingConversation.messages.find(
            (message) => message.id === retryMessageId,
          )?.turnId,
      );
      const binding = activeSessionBinding({
        ...sendingConversation,
        aiConfig: aiSelection,
      });
      if (
        previous?.errorCode === "session_missing" &&
        binding?.state === "missing" &&
        previous.connectionId === binding.connectionId
      ) {
        setPendingSwitch({
          kind: "session",
          confirm: () =>
            saveQuestion("", retryMessageId, structuredClone(binding)),
        });
        return;
      }
    }
    if (!retryMessageId) validateReferenceCount(draftReferences);
    const supersededWriteId = !retryMessageId
      ? draftWrites.cancel(chatDraftKey)
      : undefined;
    const focusedInput =
      !retryMessageId &&
      !currentTab &&
      composerInput.current === document.activeElement
        ? composerInput.current
        : null;
    submitting.current = true;
    setSubmittingQuestion(true);
    const turnId = crypto.randomUUID();
    launchingTurns.current.add(turnId);
    try {
      const selectedBase =
        newTarget ??
        sendingConversation ??
        currentComposerContext(
          currentPending?.conversation ??
            createConversation(data!, null, currentRobot.id, sendingSettings),
        );
      const selected = { ...selectedBase, aiConfig: aiSelection };
      const messageId = retryMessageId ?? crypto.randomUUID(),
        createdAt = Date.now();
      const references = retryMessageId
        ? []
        : draftReferences.map((item) => item.reference);
      const sentIds = new Set(draftReferences.map((item) => item.id));
      const sentImages = retryMessageId ? [] : (draft.imageIds ?? []);
      const sentFiles = retryMessageId ? [] : (draft.files ?? []);
      const consumeDraft = !retryMessageId
        ? {
            key: chatDraftKey,
            text,
            referenceIds: [...sentIds],
            imageIds: sentImages,
            fileIds: sentFiles.map((f) => f.id),
            supersededWriteId,
          }
        : undefined;
      const original = retryMessageId
        ? sendingConversation?.messages.find(
            (message) => message.id === retryMessageId,
          )
        : undefined;
      let readingContext = retryMessageId
        ? original?.readingContext
        : draft.readingContext !== undefined
          ? (draft.readingContext ?? undefined)
          : references.length
            ? undefined
            : isNotesView && note
              ? noteReference(note)
              : linkedReading?.contextReference("", customizedContextPages);
      if (retryMessageId) taskContext = original?.research;
      const questionInput = {
        messageId,
        turnId,
        text,
        imageIds: sentImages,
        files: sentFiles,
        references,
        createdAt,
        research: taskContext,
      };
      // 保存中的消息与草稿绑定，落盘后沿用同一个消息编号。
      if (!retryMessageId && !queued)
        setPendingQuestion({
          draftKey: chatDraftKey,
          message: createQuestionMessage(questionInput),
        });
      let contextError = "";
      if (
        readingContext &&
        !readingContext.note &&
        !readingContext.pageNumbers?.length &&
        (!retryMessageId || !readingContext.content.trim())
      ) {
        const location = readingContext.material ?? readingContext.selection;
        try {
          if (!location)
            throw new Error("关联位置已失效，请重新打开资料后提问。");
          readingContext = await relations
            .material(location)
            .readContext(materialApi.page);
        } catch (error) {
          contextError =
            error instanceof Error
              ? error.message
              : "关联内容读取失败，请重试。";
        }
      }
      if (queued) {
        if (contextError) throw new Error(contextError);
        const question = createQuestionMessage({
          ...questionInput,
          readingContext,
        });
        const changes = await sendQueue.enqueue(
          questionRequest(
            selected,
            currentRobot,
            sendingSettings,
            question,
            turnId,
            { queued: true },
          ),
          consumeDraft,
        );
        adoptSavedRecords(changes);
        if (taskContext) skillConfirmation.acknowledge(selected, taskContext);
        clearSentDraft();
        return;
      }
      function clearSentDraft() {
        setChatDraftEdits((previous) => {
          if (previous[chatDraftKey] === undefined) return previous;
          return {
            ...previous,
            [chatDraftKey]: consumeConversationDraft(
              conversationDraft(previous[chatDraftKey]),
              text,
              sentIds,
              sentImages,
              sentFiles,
            ),
          };
        });
      }
      const saved = await saveScopedChanges(
        (previous) =>
          recordQuestion(
            previous,
            {
              conversation: selected,
              ...questionInput,
              robotId: currentRobot.id,
              draftKey: chatDraftKey,
              draftReferenceIds: sentIds,
              retry: !!retryMessageId,
              create: !sendingConversation,
              readingContext,
              contextError,
              expectedBinding,
              aiSelection,
            },
            sendingSettings,
          ),
        { consumeDraft },
        (next) => {
          const conversation = next.conversations.find(
            (item) => item.id === selected.id,
          )!;
          if (
            conversation.turns.find((item) => item.id === turnId)?.status !==
            "running"
          )
            return undefined;
          const teacher = next.robots.find(
            (item) => item.id === currentRobot.id,
          )!;
          const question = conversation.messages.find(
            (item) => item.id === messageId,
          )!;
          return questionRequest(
            conversation,
            teacher,
            sendingSettings,
            question,
            turnId,
            { restart: !!expectedBinding },
          );
        },
      );
      if (isResearchView) {
        updateData((previous) =>
          researchWorkspace(previous).conversationId === research.conversationId
            ? changeResearch(previous, { conversationId: selected.id })
            : previous,
        );
      }
      if (!retryMessageId) clearSentDraft();
      const conversation = saved.conversations.find(
        (item) => item.id === selected.id,
      )!;
      if (currentPending) chatTabs.finish(conversation.id);
      else if (!sendingConversation) {
        // 没有打开页签时，首条消息会打开新对话并替换输入框。
        if (focusedInput && document.activeElement === focusedInput)
          focusAfterFirstSend.current = conversation.id;
        chatTabs.open(chatScope, conversation.id, chatTabSet);
      }
      if (
        conversation.turns.some(
          (turn) => turn.id === turnId && turn.status === "running",
        )
      )
        ai.follow(turnId);
    } catch (error) {
      if (isConversationLimitError(error)) setConversationLimitOpen(true);
      throw error;
    } finally {
      launchingTurns.current.delete(turnId);
      submitting.current = false;
      setSubmittingQuestion(false);
      setPendingQuestion(null);
    }
  }

  function retryQuestion(messageId: string) {
    return saveQuestion("", messageId);
  }

  async function saveRobotAi(target: RobotAiTarget, config: RobotAiConfig) {
    const robot = data!.robots.find(({ id }) => id === target.robotId);
    if (!robot) throw new Error("这个机器人已删除，请重新选择。");
    const useInChat = target.action === "use" && currentRobot?.id === robot.id;
    const savedConversation = useInChat ? currentConversation : undefined;
    const pendingId = useInChat ? currentPending?.conversation.id : undefined;
    const conversationId = savedConversation?.id ?? pendingId;
    const after = resolveDefaults(config, ai.settings);
    if (after.error) throw new Error(after.error);
    const selection = {
      connectionId: after.connectionId,
      modelId: after.model,
      reasoningEffort: after.reasoningEffort,
    };
    const plan = savedConversation
      ? await servicePlan(savedConversation.id, selection)
      : undefined;
    const commit = async () => {
      if (conversationId) {
        if (
          submitting.current ||
          closing.current.has(conversationId) ||
          savingConversationAi.current.has(conversationId)
        )
          throw new Error("对话正在保存，请稍后重试。");
        savingConversationAi.current.add(conversationId);
      }
      try {
        const saved = await saveChanges((previous) => {
          if (savedConversation) {
            const original = previous.conversations.find(
              ({ id }) => id === savedConversation.id,
            );
            if (
              original?.status !== "active" ||
              original.revision !== savedConversation.revision
            )
              throw new Error("当前对话已更新，请重新打开 AI 选择。");
            if (original.turns.some((turn) => turn.status === "running"))
              throw new Error("请等这条对话生成结束，再更改 AI 选择。");
          }
          return applyRobotAi(
            previous,
            robot.id,
            config,
            ai.settings,
            robot.revision,
            savedConversation?.id,
          );
        });
        const updatedRobot = saved.robots.find(({ id }) => id === robot.id)!;
        if (pendingId) {
          chatTabs.edit(pendingId, ({ conversation }) =>
            conversation.robotId === robot.id
              ? {
                  conversation: {
                    ...conversation,
                    aiConfig: initialConversationAi(updatedRobot, ai.settings),
                  },
                }
              : null,
          );
        }
        setRobotDrafts((previous) => {
          const draft = previous[robot.id];
          if (!draft) return previous;
          const next = { ...previous };
          const updated = {
            ...draft,
            aiDefaults: structuredClone(updatedRobot.aiDefaults),
            revision: updatedRobot.revision,
          };
          if (isRobotModified(updatedRobot, updated)) next[robot.id] = updated;
          else delete next[robot.id];
          return next;
        });
        if (savedConversation && plan)
          await servicePlan(savedConversation.id, selection, plan);
        showSaved();
      } finally {
        if (conversationId) savingConversationAi.current.delete(conversationId);
      }
    };
    if (plan?.needsConfirmation)
      setPendingSwitch({ kind: "service", plan, confirm: commit });
    else await commit();
  }

  async function changeRobots(robots: Robot[], defaultId: string | null) {
    const saved = await saveChanges((previous) =>
      replaceRobots(previous, robots, defaultId, ai.settings),
    );
    if (activeRobotId && !robots.some((item) => item.id === activeRobotId))
      setActiveRobotId(null);
    return saved.robots;
  }

  const generationId = generatingReplyId(
    data.conversations,
    ai.turns,
    ai.connectionErrors,
  );
  const studyAllowed = isResearchView
    ? !!linkedReading?.available ||
      !!currentConversation?.messages.length ||
      !!draft.text.trim()
    : studyActivities({
        view,
        readingKind: selection.kind,
        readingAvailable: !!availableCourses.find(
          (course) =>
            course.id === selection.courseId &&
            course.version === (selection.version ?? "example-1") &&
            course.textbooks.some(
              (item) => item.id === selection.itemId && !!item.pdf,
            ),
        ),
        materialAvailable:
          !!selectedMaterial &&
          selectedMaterial.version.status === "ready" &&
          selectedMaterial.availability?.readerAvailable !== false,
        conversationAvailable: !!currentConversation?.messages.length,
        questionDraft: hasConversationDraft(draft),
        noteAvailable: !!note,
        noteEditing: !!noteEditor || !!selectionNote || !!noteDraft,
        generating: !!generationId,
      }).length > 0;

  const researchToolsAction = isResearchView && (
    <ResearchSkillPicker
      selectedSkillId={effectiveSkillContext?.skillId ?? null}
      skills={{
        ...teachingSkills,
        select: async (...args) => {
          const result = await teachingSkills.select(...args);
          editChatDraft({
            ...draft,
            research: researchWorkspace(result).context ?? null,
          });
          return result;
        },
      }}
      onOfficial={() => setView("content")}
    />
  );
  const materialTabEntries = materialTabs.items.map((location) => ({
    key: readingDocumentKey(location),
    title: relations.material(location).title,
  }));
  const materialActiveKey = workspaceMaterial
    ? readingDocumentKey(workspaceMaterial)
    : null;

  function showMaterialHome() {
    if (materialList) return;
    if (isResearchView) {
      const scope =
        workspaceMaterial &&
        scopeForMaterial(workspaceMaterial, materials.items, subjectDirectory);
      if (scope) setResearchSubject(scope.courseId);
      setReaderHome("teaching", true);
    } else {
      const scope =
        view === "materials" && readerLocation
          ? scopeForMaterial(readerLocation, materials.items, subjectDirectory)
          : officialLibrary.scopeForSelection(selection);
      if (scope) setLibraryScope(scope);
      setReaderHome("library", true);
    }
  }

  function showNoteHome() {
    if (!noteList) leaveNoteReader(() => setReaderHome("notes", true));
  }

  function navigateSidebar(next: View) {
    if (next === "notes") {
      if (isNotesView) showNoteHome();
      else setView("notes");
      return;
    }
    if (
      (next === "library" && (inReader || subjectList)) ||
      (next === "teaching" && isResearchView)
    ) {
      showMaterialHome();
      return;
    }
    leaveNoteReader(() => {
      if (next !== "library") {
        setView(next);
        return;
      }
      if (documentTabs.active) {
        if (readerHomes.library) setView("materials");
        else openPdf(restoreReadingLocation(readingState, documentTabs.active));
        return;
      }
      setView("library");
    });
  }

  function materialHeader(actions?: ReactNode) {
    return (
      <ContentTabs
        tabs={materialTabEntries}
        home={{
          selected: materialList,
          label: "资料选择",
          onSelect: showMaterialHome,
        }}
        activeKey={materialList ? null : materialActiveKey}
        onSelect={(key) => {
          const location = materialTabs.items.find(
            (item) => readingDocumentKey(item) === key,
          );
          if (location && (materialList || key !== materialActiveKey))
            openWorkspaceMaterial(
              restoreReadingLocation(readingState, location),
            );
        }}
        onClose={closePdf}
        onOpen={openPdfPicker}
        actions={
          isResearchView ? (
            <>
              {researchToolsAction}
              {actions}
            </>
          ) : (
            actions
          )
        }
      />
    );
  }

  function noteHeader(actions?: ReactNode) {
    return (
      <ContentTabs
        label="笔记"
        tabs={openedNotes.map(({ id, title }) => ({ key: id, title }))}
        home={{
          selected: noteList,
          label: "笔记选择",
          onSelect: showNoteHome,
        }}
        activeKey={noteTab?.id ?? null}
        onSelect={openNote}
        onClose={closeNoteTab}
        onOpen={() => {
          if (!noteDraft?.saving) setNotePickerOpen(true);
        }}
        actions={actions}
      />
    );
  }

  function materialChoices(inDialog: boolean) {
    const scope: LibraryScope = inDialog
      ? { courseId: pickerSubject, kind: "textbooks" }
      : isResearchView
        ? { courseId: researchSubject, kind: "textbooks" }
        : libraryScope;
    const courseId =
      scope.courseId === null ||
      subjectDirectory.active.some((subject) => subject.id === scope.courseId)
        ? scope.courseId
        : (subjectDirectory.active[0]?.id ?? null);
    const changeSubject = inDialog
      ? setPickerSubject
      : isResearchView
        ? setResearchSubject
        : (id: string | null) =>
            setLibraryScope((current) => ({ ...current, courseId: id }));
    return (
      <SubjectContentList
        inDialog={inDialog}
        scope={{ ...scope, courseId }}
        directory={subjectDirectory}
        orders={listOrders}
        onCreateSubject={createSubject}
        onUploaded={(id) => {
          if (inDialog || isResearchView) changeSubject(id);
          else setLibraryScope({ courseId: id, kind: "textbooks" });
        }}
        onUploadedMaterials={
          inDialog || isResearchView
            ? (uploaded) => {
                const locations = uploaded.map((item) => ({
                  materialId: item.id,
                  contentVersion: item.currentVersion,
                  pageNumber: 1,
                }));
                const last = locations.at(-1);
                if (!last) return;
                locations.slice(0, -1).forEach(materialTabs.open);
                chooseMaterial(last);
              }
            : undefined
        }
        library={materials}
        materialNavigation={materialNavigation}
        materialSelection={
          isResearchView
            ? (workspaceMaterial ?? null)
            : (data!.materialSelection ?? null)
        }
        subjectPicker={{
          onChange: changeSubject,
          onSubjectAction: setSubjectAction,
        }}
        onOpenMaterial={chooseMaterial}
      />
    );
  }
  const materialNavigation: MaterialNavigation = {
    relations,
    onConversation: (item) => {
      setPickerOpen(false);
      openConversation(item);
    },
    onNote: (item) => {
      setPickerOpen(false);
      openNote(item.id);
    },
    onRemoved: closeRemovedMaterial,
  };
  const noteChoices = (inDialog: boolean) => (
    <NotebookList
      inDialog={inDialog}
      library={noteLibrary}
      relations={relations}
      directory={subjectDirectory}
      activeNoteId={note?.id ?? null}
      selectedNotebookId={selectedNotebookId}
      onNotebookChange={setSelectedNotebookId}
      onSelect={openNote}
      onCreateNotebook={async (title) => {
        const id = `notebook-${crypto.randomUUID()}`;
        await saveChanges((previous) => addNotebook(previous, id, title));
        return id;
      }}
      onCreateNote={startIndependentNote}
      unsavedNoteId={noteEdit.hasChanges ? noteEdit.draft?.id : undefined}
      onImport={async (notebookId, entries) => {
        await saveChanges((previous) =>
          importNotes(previous, notebookId, entries),
        );
        setSelectedNotebookId(notebookId);
        showSaved(`已导入 ${entries.length} 篇笔记`);
      }}
      onMessage={(source) => {
        setNotePickerOpen(false);
        openMessageSource(source);
      }}
      onLocation={(source) => {
        setNotePickerOpen(false);
        openNoteSource(source);
      }}
      onAction={async (action) => {
        await saveChanges((previous) =>
          applyNoteAction(
            previous,
            createSubjectDirectory(sourceCourses, previous.subjects),
            action,
          ),
        );
      }}
    />
  );

  const upgradeFailure = isRecordUpgradeFailure(recordLoadError)
    ? recordLoadError
    : null;
  const backupDialog = backupOpen && (
    <BackupDialog
      needsAttention={needsAttention && !upgradeFailure}
      onClose={() => setBackupOpen(false)}
      onRefresh={() => dataRefresh.refresh(undefined, false, true)}
    >
      <RefreshControls
        loadFailure={recordLoadError}
        refreshing={refresh.refreshing}
        readError={content.loadError}
        conflict={conflict}
        onRefresh={() => dataRefresh.refresh(undefined, false, true)}
        onRetry={retrySave}
        data={data}
        conflicts={conflicts}
        onResolve={(index, choice) => {
          const item = conflicts[index];
          resolveConflict(index, choice);
          const key = item?.path[1];
          if (choice === "remote" && item?.path[0] === "drafts" && key) {
            setChatDraftEdits((previous) => {
              const next = { ...previous };
              delete next[key];
              return next;
            });
          }
        }}
      />
    </BackupDialog>
  );

  if (loadState === "loading" || storageStatus.upgrading || upgradeFailure) {
    return (
      <main className={styles.startup}>
        <div>
          {upgradeFailure &&
          !storageStatus.upgrading &&
          loadState !== "loading" ? (
            <>
              <h1>无法更新用户数据</h1>
              <p role="alert">{upgradeFailure.message}</p>
              {storageStatus.upgrade?.state === "failed" && (
                <UserDataUpgradeSteps progress={storageStatus.upgrade} />
              )}
              <div className={styles.startupActions}>
                <button
                  type="button"
                  onClick={() => void retrySave().catch(() => undefined)}
                >
                  重试
                </button>
                <button type="button" onClick={() => setBackupOpen(true)}>
                  备份与恢复
                </button>
              </div>
            </>
          ) : (
            <div role="status">
              <p>
                {storageStatus.upgrading
                  ? "正在更新用户数据…"
                  : "正在读取用户数据…"}
              </p>
              {storageStatus.upgrading && storageStatus.upgrade && (
                <UserDataUpgradeSteps progress={storageStatus.upgrade} />
              )}
            </div>
          )}
        </div>
        {backupDialog}
      </main>
    );
  }

  return (
    <SelectionActionsProvider
      onChat={addReference}
      onNote={(reference, initialContent) =>
        setSelectionNote({
          id: `note-${crypto.randomUUID()}`,
          reference: structuredClone(reference),
          initialContent,
        })
      }
    >
      <main className={styles.app} data-view={view}>
        <ConversationLimitDialog
          open={conversationLimitOpen}
          onClose={() => setConversationLimitOpen(false)}
        />
        <SubjectDialog
          subjects={subjects}
          action={subjectAction}
          onClose={() => setSubjectAction(null)}
          onCreate={createSubject}
          onRename={changeSubjectName}
          onDelete={deleteSubject}
        />
        {skillConfirmation.dialog}
        <ConversationSwitchDialog
          pending={pendingSwitch}
          onClose={() => {
            pendingSwitch?.cancel?.();
            setPendingSwitch(null);
          }}
        />
        {backupDialog}
        <SidebarLayout className={styles.shell}>
          <StudyProvider
            allowed={studyAllowed}
            sceneKey={`${view}:${documentKey}:${currentConversation?.id ?? ""}:${noteTab?.id ?? ""}:${noteEditor?.id ?? ""}:${selectionNote?.id ?? ""}`}
            aiEvent={aiStudyEvent(ai.turns, Date.now())}
          >
            <Sidebar
              needsAttention={needsAttention}
              onOpenBackup={() => setBackupOpen(true)}
              ai={ai}
              view={view}
              settings={data.settings}
              onNavigate={navigateSidebar}
              onSaveProfile={(changes) =>
                saveChanges((previous) => ({
                  ...previous,
                  settings: { ...previous.settings, ...changes },
                }))
              }
              onSettingsChange={(settings) =>
                updateData((previous) => ({ ...previous, settings }))
              }
            >
              <StatusBar>
                <PwaControls
                  prepareReload={prepareReload}
                  reloadBlocker={reloadBlocker(
                    saveState,
                    unsavedFormCount,
                    submittingQuestion,
                  )}
                  saveFailure={
                    loadState === "ready" &&
                    !storageStatus.loadFailure &&
                    (saveState === "error" || conflict)
                      ? conflict
                        ? "记录存在修改冲突，请先选择要保留的内容。"
                        : saveError || "用户数据未能保存。"
                      : ""
                  }
                  saveConflict={conflict}
                  onRetrySave={async () => {
                    await retrySave();
                    return readSaveState() === "saved";
                  }}
                  onReviewSave={() => setBackupOpen(true)}
                />
                <ConversationStatus
                  conversations={data.conversations}
                  turns={ai.turns}
                  connectionErrors={ai.connectionErrors}
                  activeId={currentConversationId}
                  onOpen={(conversation) =>
                    openConversation(
                      conversation,
                      conversation.status === "active",
                    )
                  }
                />
              </StatusBar>
            </Sidebar>
          </StudyProvider>
          <section
            className={styles.workspace}
            aria-label="学习工作区"
            style={
              {
                "--sm-reading-font-size": `${data.settings.fontSize}px`,
              } as CSSProperties
            }
          >
            <ResizableColumns
              key={showChat ? "split" : "static"}
              className={showChat ? styles.columns : styles.singleColumn}
              hidden={!showChat}
              enabled={showChat}
              separatorLabel={
                isRobotView
                  ? "调整编辑区与对话栏宽度"
                  : view === "notes"
                    ? "调整笔记与对话宽度"
                    : undefined
              }
              ratio={
                data.settings.readingPaneRatio ??
                (view === "conversations" ? 0.5 : 0.618)
              }
              onRatioChange={(readingPaneRatio) =>
                updateData((previous) => {
                  const settings = { ...previous.settings };
                  if (readingPaneRatio === undefined)
                    delete settings.readingPaneRatio;
                  else settings.readingPaneRatio = readingPaneRatio;
                  return { ...previous, settings };
                })
              }
            >
              {isRobotView && (
                <div className={styles.robots}>
                  {editingSkills ? (
                    <SkillEditor
                      workspace={skillEditor}
                      onTest={startSkillTrial}
                      workspaceSwitch={robotWorkspaceSwitch}
                      skills={teachingSkills}
                      onCommunity={() => setView("content")}
                    />
                  ) : (
                    <RobotsPage
                      selectedId={requestedRobotId}
                      onSelect={setEditorRobotId}
                      workspaceSwitch={robotWorkspaceSwitch}
                      robots={data.robots}
                      defaultRobotId={data.defaultRobotId}
                      onChange={changeRobots}
                      onReorder={async (move) => {
                        await saveChanges((previous) => ({
                          ...previous,
                          robots: moveEntries(previous.robots, move),
                        }));
                      }}
                      onImport={async (robot) => {
                        const id = crypto.randomUUID();
                        const saved = await saveChanges(
                          (previous) =>
                            addImportedRobot(previous, robot, id).data,
                        );
                        return saved.robots.find((item) => item.id === id)!;
                      }}
                      onUse={async (robot) => {
                        skillEditor.flush();
                        newConversation(robot, "chat", {
                          scope: "robot:workspace",
                        });
                        setRobotChatScope("robot:workspace");
                      }}
                      aiSettings={ai.settings}
                      drafts={robotDrafts}
                      onDraftsChange={setRobotDrafts}
                    />
                  )}
                </div>
              )}
              {!materialList &&
                (inReader || (isResearchView && researchSource)) && (
                  <Suspense fallback={<p role="status">正在打开资料阅读器…</p>}>
                    <MaterialReader
                      library={materials}
                      tabbed={tabbedMaterials}
                      resolvedVersion={tabbedMaterials ? pdfVersion : undefined}
                      renderHeader={materialHeader}
                      location={readerLocation}
                      onChange={
                        isResearchView
                          ? (source) =>
                              updateData((previous) => {
                                const current =
                                  researchWorkspace(previous).source;
                                return current &&
                                  readingDocumentKey(
                                    toMaterialLocation(current),
                                  ) === readingDocumentKey(source)
                                  ? changeResearch(previous, { source })
                                  : previous;
                              })
                          : pdfWorkspace
                            ? changePdfPage
                            : selectMaterial
                      }
                      onBack={tabbedMaterials ? openPdfPicker : returnToList}
                      position={readingPosition}
                      onPageScroll={savePdfScroll}
                      continuous={
                        readingState.documents[documentKey]?.continuous ?? true
                      }
                      onContinuousChange={setReadingContinuous}
                      zoom={readingState.documents[documentKey]?.zoom ?? 1}
                      onZoomChange={setReadingZoom}
                      referenceLinks={
                        readerLocation && (
                          <RelatedLearning
                            key={readingDocumentKey(readerLocation)}
                            relations={relations}
                            target={{
                              kind: "material",
                              source: readerLocation,
                              onNote: (item) => openNote(item.id),
                              onCreateNote: startNote,
                            }}
                            onConversation={openMaterialConversation}
                          />
                        )
                      }
                    />
                  </Suspense>
                )}
              {materialList && (
                <ContentPickerPage
                  title="资料选择"
                  icon={BookOpen}
                  actions={researchToolsAction}
                  header={
                    materialTabEntries.length ? materialHeader() : undefined
                  }
                >
                  {materialChoices(false)}
                </ContentPickerPage>
              )}
              {noteList && (
                <ContentPickerPage
                  title="笔记选择"
                  icon={NotebookPen}
                  header={openedNotes.length ? noteHeader() : undefined}
                >
                  {noteChoices(false)}
                </ContentPickerPage>
              )}
              {view === "conversations" && (
                <ConversationList
                  relations={relations}
                  orders={listOrders}
                  conversations={data.conversations.filter(
                    (item) => item.status !== "deleted",
                  )}
                  robots={data.robots}
                  drafts={data.drafts}
                  activeId={currentConversation?.id ?? null}
                  onOpen={openConversation}
                  onReturn={(conversation) =>
                    openConversation(conversation, true)
                  }
                  onNew={() => void requestNewConversation("list")}
                  onUpdate={manageConversation}
                  onDelete={removeConversation}
                />
              )}
              {isNotesView && noteTab && (
                <NoteReader
                  key={noteTab.id}
                  id={noteTab.id}
                  note={note}
                  positions={notePositions}
                  tags={
                    note
                      ? customNoteTagIds(note).map(
                          (id) =>
                            noteTags(noteLibrary, subjectDirectory).find(
                              (tag) => tag.id === id,
                            )?.title ?? "标签不可用",
                        )
                      : []
                  }
                  header={noteHeader}
                  referenceLinks={
                    note && (
                      <RelatedLearning
                        key={note.id}
                        relations={relations}
                        target={{
                          kind: "note",
                          note,
                          onLocation: openNoteSource,
                          onMessage: openMessageSource,
                        }}
                        onConversation={(item) => {
                          if (
                            item.status === "active" &&
                            item.noteId === note.id &&
                            !item.research
                          )
                            openNote(note.id, item.id);
                          else openConversation(item);
                        }}
                      />
                    )
                  }
                  draft={noteDraft}
                  paper={data.settings.notePaper ?? "default"}
                  onPaper={(notePaper) =>
                    updateData((previous) => ({
                      ...previous,
                      settings: { ...previous.settings, notePaper },
                    }))
                  }
                  onMode={(mode) => {
                    if (noteDraft)
                      noteEdit.update(noteDraft.id, { mode, error: "" });
                    else if (note && mode === "markdown")
                      noteEdit.begin(note, mode);
                  }}
                  onDraftChange={(change) =>
                    noteEdit.update(noteTab.id, change)
                  }
                  onEdit={() => {
                    if (note) noteEdit.begin(note);
                  }}
                  onCancel={() => noteEdit.requestExit("cancel")}
                  onSave={() => void noteEdit.commit()}
                  onChooseNotebook={
                    missingNotebook
                      ? () => setEditNotebookDestination(true)
                      : undefined
                  }
                />
              )}
              {showChat && (
                <ChatPanel
                  key={`chat:${chatDraftKey}`}
                  inputRef={composerInput}
                  selectedSkill={
                    effectiveSkillContext?.skillTitle
                      ? {
                          title: effectiveSkillContext.skillTitle,
                          clearLabel: editingSkills
                            ? "退出技能测试"
                            : "不使用技能",
                          onClear: () => {
                            editChatDraft({ ...draft, research: null });
                            if (editingSkills) skillEditor.flush();
                            else if (isResearchView)
                              void teachingSkills.select(null).catch(() => {});
                          },
                        }
                      : undefined
                  }
                  hasDraft={hasConversationDraft(draft)}
                  onTakeQueued={takeQueuedMessage}
                  onRestoreDraft={
                    draft.savedDrafts?.length
                      ? () => editChatDraft(restoreSavedDraft(draft))
                      : undefined
                  }
                  researchMode={
                    isResearchView ||
                    currentConversation?.research?.kind === "question-research"
                  }
                  fontSize={
                    data.settings.chatFontSize ?? data.settings.fontSize
                  }
                  onFontSizeChange={(chatFontSize) =>
                    updateData((previous) => ({
                      ...previous,
                      settings: { ...previous.settings, chatFontSize },
                    }))
                  }
                  suggestions={
                    isResearchView ||
                    currentConversation?.research?.kind === "question-research"
                      ? (teachingSkills.items.find(
                          (t) =>
                            t.id ===
                            (isResearchView
                              ? research.selectedSkillId
                              : currentConversation?.research?.skillId),
                        )?.suggestions ?? [
                          "根据当前资料完成任务。",
                          "调整刚才的结果，补充必要说明。",
                        ])
                      : undefined
                  }
                  draft={draft.text}
                  onDraftChange={(text) => editChatDraft({ ...draft, text })}
                  draftFiles={draft.files}
                  draftImageIds={draft.imageIds}
                  onDraftAttachmentsChange={(attachments) =>
                    editChatDraft({ ...draft, ...attachments })
                  }
                  robots={data.robots}
                  robotId={currentRobot?.id ?? null}
                  conversation={currentConversation}
                  pendingQuestion={
                    pendingQuestion?.draftKey === chatDraftKey
                      ? pendingQuestion.message
                      : undefined
                  }
                  tabs={conversationTabs}
                  activeTabId={currentTab?.id ?? null}
                  pendingTabs={
                    new Set(
                      conversationTabs
                        .filter(
                          (tab) => pendingTabs[tab.id]?.conversation === tab,
                        )
                        .map((tab) => tab.id),
                    )
                  }
                  closingTabs={closingTabs}
                  tabMenu={{
                    open: chatTabMenuOpen,
                    listRef: chatTabMenuList,
                    onOpenChange: (open) =>
                      setChatTabMenu(open ? { view, scope: chatScope } : null),
                  }}
                  onSelectTab={selectConversationTab}
                  onCloseTab={dismissConversationTab}
                  focusMessage={messageFocus}
                  conversations={data.conversations}
                  onUpdate={manageConversation}
                  onDelete={removeConversation}
                  recommendationsExpanded={recommendationsExpanded}
                  onToggleRecommendations={() =>
                    setRecommendationsExpanded((expanded) => !expanded)
                  }
                  contextLabel={
                    draft.readingContext !== undefined
                      ? (draft.readingContext?.title ?? null)
                      : contextLabel
                  }
                  pageSelection={
                    draft.readingContext !== undefined
                      ? undefined
                      : contextPageSelection
                  }
                  pageSelectionKey={contextDocumentKey}
                  pageSelectionTitle={
                    tabbedMaterials ? linkedReading?.title : undefined
                  }
                  robotPicker={(canUse) => (
                    <RobotAiPicker
                      robots={data.robots}
                      activeRobotId={currentRobot?.id ?? null}
                      unavailableName={currentTab?.robotIdentity?.name}
                      canUse={canUse}
                      open={!!visibleRobotPicker}
                      target={robotAiTarget}
                      canApply={canApplyRobotAi}
                      settings={ai.settings}
                      onOpenChange={changeRobotPickerOpen}
                      onTargetChange={changeRobotPickerTarget}
                      onSave={saveRobotAi}
                    />
                  )}
                  onNew={() => requestNewConversation("chat")}
                  sendQueue={sendQueue}
                  onSend={sendQuestion}
                  onRetryMessage={retryQuestion}
                  onOpenReference={openReference}
                  references={draftReferences}
                  onRemoveReference={(id) =>
                    editChatDraft({
                      ...draft,
                      references: draftReferences.filter(
                        (item) => item.id !== id,
                      ),
                    })
                  }
                  ai={ai}
                />
              )}
            </ResizableColumns>
            {(inReader || isResearchView) && pickerOpen && (
              <ContentPickerDialog
                open={pickerOpen}
                onOpenChange={setPickerOpen}
              >
                {materialChoices(true)}
              </ContentPickerDialog>
            )}
            {isNotesView && openedNotes.length > 0 && notePickerOpen && (
              <ContentPickerDialog
                open={notePickerOpen}
                onOpenChange={setNotePickerOpen}
                title="笔记选择"
                icon={NotebookPen}
              >
                {noteChoices(true)}
              </ContentPickerDialog>
            )}
            {view === "content" && (
              <DiscoveryPage
                refreshMaterials={content.refresh}
                refreshSkills={teachingSkills.refresh}
                communityChecking={content.checking || teachingSkills.checking}
              >
                {({ query, onQuery, favorites }) => (
                  <ContentManager
                    contentServiceUrl={data.settings.contentServiceUrl}
                    onSaveContentService={(contentServiceUrl) =>
                      saveChanges((previous) => ({
                        ...previous,
                        settings: { ...previous.settings, contentServiceUrl },
                      }))
                    }
                    favorites={favorites}
                    query={query}
                    onQuery={onQuery}
                    content={content}
                    skills={teachingSkills}
                    onUseSkill={() => setView("teaching")}
                    library={officialLibrary}
                    operation={officialOperation}
                    materials={materials}
                    materialNavigation={materialNavigation}
                    onInstall={async (id, update) => {
                      const saved = await officialService.acquire(id, update);
                      if (saved) showSaved("资料已保存");
                      return saved;
                    }}
                    onRead={(id) => readOfficial(id, selection, true)}
                  />
                )}
              </DiscoveryPage>
            )}
          </section>
        </SidebarLayout>
        {selectionNote && (
          <SelectionNoteDialog
            key={selectionNote.id}
            id={selectionNote.id}
            reference={selectionNote.reference}
            initialContent={selectionNote.initialContent}
            library={noteLibrary}
            onClose={() => setSelectionNote(null)}
            onSave={async (destination, content) => {
              const { reference, id } = selectionNote;
              const source = reference.material ?? reference.selection;
              await saveChanges((previous) => {
                const original = reference.message
                  ? previous.conversations.find(
                      (item) => item.id === reference.message!.conversationId,
                    )
                  : undefined;
                const linkedSource =
                  source ?? original?.material ?? original?.selection ?? null;
                const material = linkedSource
                  ? new LearningMaterial(
                      linkedSource,
                      readSnapshot().allCourses,
                      materials.items,
                      new OfficialLibrary(readSnapshot(), previous),
                    )
                  : null;
                return createNote(
                  previous,
                  {
                    title:
                      truncateNoteTitle(notePreview(content)) || "选段笔记",
                    content,
                    notebookId:
                      destination.kind === "existing"
                        ? destination.notebookId
                        : "notebook-unclassified",
                    destination,
                  },
                  source,
                  material?.subjectId ?? null,
                  id,
                  reference,
                );
              });
              if (isNotesView) openNote(id);
              else noteTabs.open(id);
              showSaved("已添加到笔记");
            }}
          />
        )}
        {noteEditor && (
          <NoteEditorDialog
            key={noteEditor.id}
            target={noteEditor}
            library={noteLibrary}
            sourceLabel={
              editorMaterial
                ? `${editorMaterial.title} · ${editorMaterial.position}`
                : ""
            }
            onClose={() => setNoteEditor(null)}
            onSave={async (value) => {
              const target = noteEditor;
              await saveChanges((previous) => {
                const official = new OfficialLibrary(readSnapshot(), previous);
                const material = target.source
                  ? new LearningMaterial(
                      target.source,
                      readSnapshot().allCourses,
                      materials.items,
                      official,
                    )
                  : null;
                return createNote(
                  previous,
                  value,
                  target.source,
                  material?.subjectId ?? null,
                  target.id,
                );
              });
              openNote(target.id);
              showSaved("笔记已保存");
            }}
          />
        )}
        {noteEdit.exit && noteEdit.draft && (
          <NoteExitDialog
            draft={noteEdit.draft}
            kind={noteEdit.exit.kind}
            onContinue={noteEdit.continueEditing}
            onDiscard={noteEdit.discard}
            onSave={() => void noteEdit.commit()}
          />
        )}
        {editNotebookDestination && noteDraft?.kind === "new" && (
          <NoteCreationDialog
            kind="note"
            library={noteLibrary}
            initial={noteDraft.destination}
            changeDestination
            onClose={() => setEditNotebookDestination(false)}
            onConfirm={(destination) =>
              noteEdit.setDestination(noteDraft.id, destination)
            }
          />
        )}
      </main>
    </SelectionActionsProvider>
  );
}

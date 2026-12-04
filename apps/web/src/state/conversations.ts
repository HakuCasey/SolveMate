import { isSupportedReadingLocation } from "../reading/reference";
import { DataRequestError, requireCurrentRecord } from "../refresh/errors";
import type {
  AppData,
  Conversation,
  ConversationDraft,
  ReadingSelection,
  Robot,
  AiSettings,
  MaterialLocation,
  LearningLocation,
  RobotAiDefaults,
} from "@solvemate/contracts";
import {
  requireConversationCapacity,
  uniqueConversationTitle,
} from "./conversation-limits";
import { materialLocation } from "../materials/location";
import { clientRuntime } from "../version";
import { retainSessionBindings } from "../ai/session-bindings";
import { initialConversationAi, resolveDefaults } from "../ai/robot-config";
import { maxRobots } from "@solvemate/contracts";
import { isRobotModified, robotNameError, robotLimitMessage } from "./robots";
import {
  conversationDraftKey,
  conversationDraft,
  hasConversationDraft,
  storeConversationDraft,
} from "./conversation-drafts";
import { dataEqual } from "../refresh/merge";

export function sameContent(
  a: ReadingSelection | null,
  b: ReadingSelection | null,
): boolean {
  if (!a || !b) return a === b;
  return (
    isSupportedReadingLocation(a) &&
    isSupportedReadingLocation(b) &&
    a.courseId === b.courseId &&
    a.version === b.version &&
    a.kind === b.kind &&
    a.itemId === b.itemId
  );
}

/** 按学习活动找最近的未归档会话；改名或改标签不改变恢复顺序。 */
export function latestConversation(conversations: Conversation[]) {
  return conversations.reduce<Conversation | undefined>((latest, item) => {
    if (item.status !== "active") return latest;
    const activity = item.lastActivityAt ?? item.createdAt ?? 0;
    const previousActivity = latest
      ? (latest.lastActivityAt ?? latest.createdAt ?? 0)
      : -1;
    return !latest ||
      activity > previousActivity ||
      (activity === previousActivity &&
        (item.createdAt ?? 0) > (latest.createdAt ?? 0))
      ? item
      : latest;
  }, undefined);
}

/** 同一资料版本的各页共用页签。标题与最近活动不影响排列。 */
export function conversationsForSource(
  conversations: Conversation[],
  source: LearningLocation | null,
  research = false,
) {
  const location = (value: LearningLocation) =>
    "materialId" in value
      ? value
      : isSupportedReadingLocation(value)
        ? materialLocation(value)
        : null;
  const target = source && location(source);
  return conversations
    .filter((item) => {
      if (
        item.status !== "active" ||
        (research
          ? item.research?.kind !== "question-research"
          : !!item.research)
      )
        return false;
      const origin = item.material ?? item.selection;
      if (!source || !origin) return !source && !origin;
      const candidate = location(origin);
      return (
        !!target &&
        candidate?.materialId === target.materialId &&
        candidate.contentVersion === target.contentVersion
      );
    })
    .sort(
      (a, b) =>
        (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id.localeCompare(b.id),
    );
}

export function preferredConversation(
  matching: Conversation[],
  preferredId: string | null,
) {
  return (
    matching.find((item) => item.id === preferredId) ??
    latestConversation(matching)
  );
}

export function conversationForReading(
  conversations: Conversation[],
  selection: ReadingSelection,
  preferredId: string | null = null,
) {
  return preferredConversation(
    conversationsForSource(conversations, selection),
    preferredId,
  );
}

/** 分配页签需要的稳定编号，名额在正式写入记录时检查。 */
export function createConversation(
  data: AppData,
  selection: ReadingSelection | null = null,
  robotId = data.defaultRobotId,
  settings: AiSettings | null = null,
  reason: Conversation["creationReason"] = "new",
  sourceId: string | null = null,
  material: MaterialLocation | null = null,
): Conversation {
  const robot = data.robots.find((item) => item.id === robotId),
    now = Date.now();
  return {
    schemaVersion: 3,
    revision: 1,
    id: crypto.randomUUID(),
    title: uniqueConversationTitle(data.conversations, "新对话"),
    titleSource: "default",
    label: null,
    status: "active",
    createdAt: now,
    updatedAt: now,
    lastActivityAt: null,
    archivedAt: null,
    deletedAt: null,
    origin: "local",
    creationReason: reason,
    sourceConversationId: sourceId,
    createdWith: clientRuntime(),
    robotId: robot?.id ?? null,
    robotIdentity: robot
      ? { id: robot.id, name: robot.name, icon: robot.icon }
      : null,
    selection: selection ? structuredClone(selection) : null,
    ...(material ? { material: structuredClone(material) } : {}),
    aiConfig: initialConversationAi(robot, settings),
    binding: null,
    turns: [],
    messages: [],
    example: false,
  };
}

/** 关闭含有输入的新页签时，对话与待发送内容在同一次保存中写入。 */
export function saveUnsentConversation(
  data: AppData,
  candidate: Conversation,
  draft: ConversationDraft,
): AppData {
  if (!hasConversationDraft(draft)) return data;
  const key = conversationDraftKey(candidate.id);
  const saved = data.conversations.find(({ id }) => id === candidate.id);
  if (saved) {
    if (
      saved.status === "active" &&
      !saved.messages.length &&
      dataEqual(conversationDraft(data.drafts?.[key]), draft)
    )
      return data;
    throw new DataRequestError(
      "这条对话已在另一个窗口保存，当前输入已保留。",
      "conversation_changed",
      409,
    );
  }
  requireConversationCapacity(data.conversations, "active");
  const title = uniqueConversationTitle(data.conversations, candidate.title);
  const now = Date.now();
  return storeConversationDraft(
    {
      ...data,
      conversations: [
        { ...candidate, title, createdAt: now, updatedAt: now },
        ...data.conversations,
      ],
    },
    key,
    draft,
  );
}
export type ConversationChange = Partial<
  Pick<Conversation, "title" | "label" | "status">
>;
export function updateConversation(
  data: AppData,
  id: string,
  change: ConversationChange,
  expectedRevision?: number,
): AppData {
  requireCurrentRecord(
    data.conversations.find(
      (item) => item.id === id && item.status !== "deleted",
    ),
    expectedRevision,
    "对话",
  );
  if (change.status === "active" || change.status === "archived")
    requireConversationCapacity(data.conversations, change.status, id);
  const title = change.title?.trim(),
    label = change.label?.trim();
  if (title !== undefined && (!title || title.length > 100))
    throw new Error("请输入 1–100 字的对话名称。");
  if (label !== undefined && (!label || label.length > 24))
    throw new Error("标签名称不能超过 24 字。");
  return {
    ...data,
    conversations: data.conversations.map((item) => {
      if (item.id !== id || item.status === "deleted") return item;
      requireCurrentRecord(item, expectedRevision, "对话");
      if (change.status === "deleted") throw new Error("请使用删除对话操作。");
      return {
        ...item,
        ...change,
        revision: item.revision + 1,
        updatedAt: Date.now(),
        ...(title === undefined
          ? {}
          : { title, titleSource: "manual" as const }),
        ...(change.label === undefined
          ? {}
          : { label: label && label !== "无标签" ? label : null }),
        ...(change.status === undefined
          ? {}
          : { archivedAt: change.status === "archived" ? Date.now() : null }),
      };
    }),
  };
}
export function deleteConversation(data: AppData, id: string): AppData {
  return {
    ...data,
    conversations: data.conversations.map((item) =>
      item.id === id && item.status !== "deleted"
        ? {
            ...item,
            status: "deleted",
            deletedAt: Date.now(),
            updatedAt: Date.now(),
            revision: item.revision + 1,
          }
        : item,
    ),
  };
}

/** 更新机器人默认选择；只有显式指定的当前对话同步选择，历史对话保持原值。 */
export function applyRobotAi(
  data: AppData,
  robotId: string,
  config: RobotAiDefaults,
  settings: AiSettings | null,
  expectedRevision?: number,
  currentConversationId?: string,
): AppData {
  const robot = data.robots.find((item) => item.id === robotId);
  requireCurrentRecord(robot, expectedRevision, "机器人配置");
  const effective = resolveDefaults(config, settings);
  if (effective.error) throw new Error(effective.error);
  return {
    ...data,
    robots: data.robots.map((item) =>
      item.id === robotId
        ? {
            ...item,
            revision: item.revision + 1,
            aiDefaults: structuredClone(config),
          }
        : item,
    ),
    conversations: data.conversations.map((item) =>
      item.id === currentConversationId &&
      item.robotId === robotId &&
      item.status === "active"
        ? {
            ...retainSessionBindings(item),
            revision: item.revision + 1,
            updatedAt: Date.now(),
            aiConfig: {
              connectionId: effective.connectionId,
              modelId: effective.model,
              reasoningEffort: effective.reasoningEffort,
            },
          }
        : item,
    ),
  };
}

/** 删除机器人仅影响可用列表，旧会话保留原编号，不改为其他机器人。 */
export function replaceRobots(
  data: AppData,
  robots: Robot[],
  defaultId: string | null,
  settings?: AiSettings | null,
): AppData {
  if (robots.length > maxRobots && robots.length > data.robots.length)
    throw new DataRequestError(robotLimitMessage, "robot_limit_reached", 422);
  let next = data;
  for (const robot of robots) {
    const saved = next.robots.find((item) => item.id === robot.id);
    if (!saved || isRobotModified(saved, robot)) {
      const error = robotNameError(robots, robot);
      if (error) throw new DataRequestError(error, "robot_name_duplicate", 422);
    }
    if (
      saved &&
      JSON.stringify(saved.aiDefaults) !== JSON.stringify(robot.aiDefaults)
    )
      next = applyRobotAi(
        next,
        robot.id,
        robot.aiDefaults,
        settings ?? null,
        robot.revision,
      );
  }
  const ids = new Set(robots.map((item) => item.id));
  return {
    ...next,
    defaultRobotId:
      defaultId && ids.has(defaultId) ? defaultId : (robots[0]?.id ?? null),
    robots: robots.map((robot) => {
      const saved = data.robots.find((item) => item.id === robot.id);
      if (
        saved &&
        isRobotModified(saved, robot) &&
        saved.revision !== robot.revision
      )
        requireCurrentRecord(saved, robot.revision, "机器人配置");
      return saved && isRobotModified(saved, robot)
        ? { ...robot, revision: saved.revision + 1 }
        : robot;
    }),
    conversations: next.conversations.map((conversation) => {
      const author = data.robots.find(
        (item) => item.id === conversation.robotId,
      );
      const identity =
        conversation.robotIdentity ??
        (author
          ? { id: author.id, name: author.name, icon: author.icon }
          : null);
      return {
        ...conversation,
        robotIdentity: identity,
        messages: conversation.messages.map((message) => {
          if (message.role !== "assistant") return message;
          const bot = data.robots.find(
            (item) => item.id === (message.botId ?? conversation.robotId),
          );
          return {
            ...message,
            botId: message.botId ?? bot?.id,
            botName: message.botName ?? bot?.name,
            botIcon: message.botIcon ?? bot?.icon,
          };
        }),
      };
    }),
  };
}

/** 翻页不新建会话；同一资料固定版本继续最近的未归档对话。 */
export function conversationForMaterial(
  conversations: Conversation[],
  location: MaterialLocation,
  preferredId: string | null = null,
) {
  return preferredConversation(
    conversationsForSource(conversations, location),
    preferredId,
  );
}

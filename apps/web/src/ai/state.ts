import {
  retainSessionBindings,
  receiveSessionBinding,
  sessionBindings,
} from "./session-bindings";
import type {
  AppData,
  Message,
  SessionTurn,
  AiTurn,
  AiSettings,
} from "@solvemate/contracts";

/** 保存结果和刷新结果共用版本判断，拒绝较早的配置快照。 */
export function latestAiSettings(
  current: AiSettings | null,
  incoming: AiSettings,
): AiSettings {
  if (!current) return incoming;
  if (incoming.preferencesRevision < current.preferencesRevision)
    return current;
  for (const connection of current.connections) {
    const next = incoming.connections.find((item) => item.id === connection.id);
    if (next && next.revision < connection.revision) return current;
    // 删除连接会推进偏好版本；同版本缺少记录只能是较早的读取。
    if (!next && incoming.preferencesRevision === current.preferencesRevision)
      return current;
  }
  return incoming;
}

type TurnState = Pick<
  SessionTurn,
  "revision" | "status" | "submissionStatus" | "snapshot"
>;

/** 保存和实时显示按相同规则接受快照。服务受理可以纠正客户端先前的查无记录或提交结果未知。 */
export function shouldApplyTurn(
  saved: TurnState | undefined,
  received: AiTurn,
) {
  if (!saved) return true;
  if (received.revision < saved.revision) return false;
  if (
    received.submissionStatus === "accepted" &&
    ((saved.status === "interrupted" &&
      saved.submissionStatus === "rejected" &&
      !saved.snapshot) ||
      (saved.status === "running" && saved.submissionStatus === "uncertain"))
  )
    return true;
  if (saved.status !== "running" && received.status === "running")
    return saved.status === "unconfirmed" && received.revision > saved.revision;
  return !saved.snapshot || received.revision > saved.revision;
}

export function liveTurnFor(
  saved: SessionTurn | undefined,
  received: AiTurn | undefined,
) {
  if (!saved || !received) return undefined;
  // 同一快照的工具和权限信息只在实时记录里。
  const same =
    saved.revision === received.revision &&
    saved.status === received.status &&
    saved.submissionStatus === received.submissionStatus;
  return same || shouldApplyTurn(saved, received) ? received : undefined;
}

/** 本机结果只更新执行和已确认绑定，不改写当前模型选择或复活已删除对话。 */
export function mergeAiTurn<T extends Pick<AppData, "conversations">>(
  data: T,
  turn: AiTurn,
): T {
  const conversations = data.conversations.map((conversation) => {
    if (
      conversation.id !== turn.conversationId ||
      conversation.status === "deleted"
    )
      return conversation;
    if (conversation.robotId && conversation.robotId !== turn.teacher.id)
      throw new Error("回复对应的机器人与当前对话不一致，对话配置未更改。");
    const existingBinding = sessionBindings(conversation).find(
      (binding) => binding.connectionId === turn.connectionId,
    );
    let bound = retainSessionBindings(conversation);
    if (turn.binding) bound = receiveSessionBinding(bound, turn.binding);
    else if (!existingBinding && turn.externalSessionId && turn.protocol)
      bound = receiveSessionBinding(bound, {
        conversationId: conversation.id,
        connectionId: turn.connectionId,
        protocol: turn.protocol,
        externalSessionId: turn.externalSessionId,
        state: "bound",
        revision: 1,
      });
    const previous = conversation.turns.find((item) => item.id === turn.id);
    if (!shouldApplyTurn(previous, turn))
      return bound === conversation
        ? conversation
        : { ...bound, revision: conversation.revision + 1 };
    const messages = conversation.messages.map((item) =>
      conversation.example && !item.turnId ? { ...item, example: true } : item,
    );
    if (!messages.some((item) => item.id === turn.userMessageId))
      messages.push({
        id: turn.userMessageId,
        role: "user",
        content: turn.text,
        ...(turn.files?.length ? { files: structuredClone(turn.files) } : {}),
        ...(turn.imageIds?.length ? { imageIds: [...turn.imageIds] } : {}),
        ...(turn.research ? { research: structuredClone(turn.research) } : {}),
        createdAt: turn.startedAt,
        turnId: turn.id,
        ...(turn.readingContext
          ? { readingContext: structuredClone(turn.readingContext) }
          : {}),
        ...(turn.references
          ? { references: structuredClone(turn.references) }
          : {}),
        ...(turn.reference
          ? { reference: structuredClone(turn.reference) }
          : {}),
      });
    if (turn.content) {
      const assistant: Message = {
        id: turn.assistantMessageId,
        role: "assistant",
        content: turn.content,
        createdAt: turn.completedAt ?? turn.startedAt,
        turnId: turn.id,
        botId: turn.teacher.id,
        botName: turn.teacher.name,
        botIcon: turn.teacher.icon,
        model: turn.model,
      };
      const index = messages.findIndex((item) => item.id === assistant.id);
      if (index < 0) messages.push(assistant);
      else messages[index] = assistant;
    }
    const result: SessionTurn = {
      id: turn.id,
      revision: turn.revision,
      submissionStatus: turn.submissionStatus,
      ...(turn.errorCode ? { errorCode: turn.errorCode } : {}),
      ...(turn.externalSessionId
        ? { externalSessionId: turn.externalSessionId }
        : {}),
      connectionId: turn.connectionId,
      status: turn.status,
      startedAt: previous?.startedAt ?? turn.startedAt,
      ...(turn.completedAt !== undefined
        ? { completedAt: turn.completedAt }
        : {}),
      ...(turn.externalTurnId ? { externalTurnId: turn.externalTurnId } : {}),
      error: turn.error,
      model: turn.model,
      userMessageId: turn.userMessageId,
      phase: turn.phase,
      lastActivityAt: turn.lastActivityAt,
      waitingForProgress: !!turn.waitingForProgress,
      snapshot: structuredClone(turn.snapshot),
      dispatch: turn.dispatch ? structuredClone(turn.dispatch) : null,
      reportedModelId: turn.reportedModelId,
    };
    const turns = [
      ...conversation.turns.filter((item) => item.id !== turn.id),
      result,
    ].toSorted((a, b) => a.startedAt - b.startedAt);
    messages.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    return {
      ...bound,
      revision: conversation.revision + 1,
      example: false,
      aiConfig: conversation.aiConfig.connectionId
        ? conversation.aiConfig
        : {
            connectionId: turn.connectionId,
            modelId: turn.snapshot.requestedModelId,
            reasoningEffort: turn.snapshot.reasoningEffort,
          },
      messages: orderConversationMessages(messages, turns),
      turns,
      updatedAt: Math.max(
        conversation.updatedAt,
        turn.completedAt ?? turn.lastActivityAt,
      ),
      lastActivityAt: Math.max(
        conversation.lastActivityAt ?? 0,
        turn.startedAt,
        turn.content ? (turn.completedAt ?? turn.lastActivityAt) : 0,
      ),
    };
  });
  return conversations.every(
    (item, index) => item === data.conversations[index],
  )
    ? data
    : { ...data, conversations };
}

/** 显示时把重试所得回复放到原问题下方，存储顺序继续对应实际收发顺序。 */
export function orderConversationMessages(
  messages: Message[],
  turns: SessionTurn[],
) {
  const questionIds = new Set(
    messages.filter((item) => item.role === "user").map((item) => item.id),
  );
  const questionByTurn = new Map(
    turns.map((item) => [item.id, item.userMessageId]),
  );
  for (const message of messages)
    if (
      message.role === "user" &&
      message.turnId &&
      questionByTurn.has(message.turnId)
    )
      questionByTurn.set(message.turnId, message.id);
  const replies = new Map<string, Message[]>();
  const linkedReplies = new Set<string>();
  for (const message of messages) {
    const questionId = message.turnId
      ? questionByTurn.get(message.turnId)
      : undefined;
    if (
      message.role !== "assistant" ||
      !questionId ||
      !questionIds.has(questionId)
    )
      continue;
    const group = replies.get(questionId) ?? [];
    group.push(message);
    replies.set(questionId, group);
    linkedReplies.add(message.id);
  }
  return messages.flatMap((message) =>
    linkedReplies.has(message.id)
      ? []
      : [message, ...(replies.get(message.id) ?? [])],
  );
}

import {
  conversationMetadata,
  type AiSettings,
  type Conversation,
  type Message,
  type Robot,
  type TurnInput,
} from "@solvemate/contracts";
import {
  isSupportedReadingReference,
  messageReferences,
} from "../reading/reference";
import { clientRuntime } from "../version";
import { resolveConversationAi } from "./robot-config";
import { activeSessionBinding } from "./session-bindings";

export function questionRequest(
  conversation: Conversation,
  robot: Robot,
  settings: AiSettings | null,
  question: Message,
  turnId: string,
  { restart = false } = {},
): TurnInput {
  const resolved = resolveConversationAi(conversation, robot, settings);
  const binding = activeSessionBinding(conversation);
  const readingContext = question.readingContext;
  return {
    id: turnId,
    conversationId: conversation.id,
    connectionId: resolved.connectionId,
    ...(resolved.connectionRevision
      ? { connectionRevision: resolved.connectionRevision }
      : {}),
    ...(binding?.externalSessionId
      ? {
          externalSessionId: binding.externalSessionId,
          bindingRevision: binding.revision,
        }
      : {}),
    conversationSnapshot: conversationMetadata(conversation),
    robotRevision: robot.revision,
    client: clientRuntime(),
    userMessageId: question.id,
    ...(restart ? { restartSession: true } : {}),
    text: question.content,
    ...(question.imageIds?.length ? { imageIds: question.imageIds } : {}),
    ...(question.files?.length ? { files: question.files } : {}),
    ...(question.research ? { research: question.research } : {}),
    teacher: {
      id: robot.id,
      name: robot.name,
      prompt: robot.prompt,
      icon: robot.icon,
    },
    model: resolved.model,
    reasoningEffort: resolved.reasoningEffort,
    reference: null,
    ...(readingContext && isSupportedReadingReference(readingContext)
      ? { readingContext }
      : {}),
    references: messageReferences(question).filter(isSupportedReadingReference),
    // 本机服务在保存问题或领取排队消息时，从正式对话读取历史。
    history: [],
  };
}

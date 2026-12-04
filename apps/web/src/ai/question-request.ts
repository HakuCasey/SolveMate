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
  { restart = false, queued = false } = {},
): TurnInput {
  const resolved = resolveConversationAi(conversation, robot, settings);
  const binding = activeSessionBinding(conversation);
  const readingContext = question.readingContext;
  const historyEnd = conversation.messages.findIndex(
    (item) => item.id === question.id,
  );
  const history = queued
    ? []
    : conversation.messages
        .slice(0, historyEnd < 0 ? undefined : historyEnd)
        .slice(-24)
        .map((item) => ({
          id: item.id,
          role: item.role,
          content: item.content.slice(-5000),
          ...(item.files?.length ? { files: item.files } : {}),
          ...(item.research ? { research: item.research } : {}),
          ...(item.readingContext &&
          isSupportedReadingReference(item.readingContext)
            ? { readingContext: item.readingContext }
            : {}),
          references: messageReferences(item).filter(
            isSupportedReadingReference,
          ),
        }));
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
    history,
  };
}

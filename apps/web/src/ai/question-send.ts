import type {
  AiSettings,
  Conversation,
  Robot,
  SessionBinding,
} from "@solvemate/contracts";
import {
  createQuestionMessage,
  recordQuestion,
  type QuestionInput,
} from "../state/questions";
import type { LocalDataController } from "../storage/controller";
import type { SendQueue } from "./useSendQueue";
import { questionRequest } from "./question-request";
import { initialConversationAi } from "./robot-config";
import { servicePlan, type ServicePlan } from "./service-selection";
import { activeSessionBinding } from "./session-bindings";

interface SendTarget {
  conversation?: Conversation;
  robot: Robot;
  retryMessageId?: string;
  restartBinding?: SessionBinding;
  queue: Pick<SendQueue, "paused" | "items">;
}

/** 确认前不扣除草稿。排队消息由本机服务在出队时确认目标服务。 */
export async function prepareQuestionSend(
  { conversation, robot, retryMessageId, restartBinding, queue }: SendTarget,
  refresh: () => Promise<AiSettings | null>,
  confirm: (
    plan: ServicePlan,
    accept: () => Promise<ServicePlan>,
  ) => Promise<ServicePlan | null>,
) {
  if (conversation?.status === "archived")
    throw new Error("对话已归档，请先移回进行中。");
  const generating = conversation?.turns.some(
    (turn) => turn.status === "running",
  );
  if (retryMessageId && generating)
    throw new Error("此对话正在生成，请稍后重试。");
  // 暂停时输入栏只发当前草稿，已暂停的消息由用户决定何时继续。
  const queued =
    !retryMessageId &&
    !!conversation &&
    (!!generating || (!queue.paused && queue.items.length > 0));
  let plan: ServicePlan | undefined;
  if (conversation) {
    const current = await servicePlan(conversation.id);
    if (!queued && current.needsConfirmation) {
      const accepted = await confirm(current, () =>
        servicePlan(conversation.id, undefined, current),
      );
      if (!accepted) return null;
      plan = accepted;
    } else plan = current;
  }

  const settings = await refresh();
  if (!settings) throw new Error("读取连接设置失败，请重试。");
  const selection = plan?.selection ?? initialConversationAi(robot, settings);
  // 原会话丢失的确认只对原服务有效，切换服务时走服务重建流程。
  const expectedBinding =
    restartBinding?.connectionId === selection.connectionId
      ? restartBinding
      : undefined;
  if (retryMessageId && conversation && !expectedBinding && !plan?.change) {
    const question = conversation.messages.find((m) => m.id === retryMessageId);
    const previous = conversation.turns.find((t) => t.id === question?.turnId);
    const binding = activeSessionBinding({
      ...conversation,
      aiConfig: selection,
    });
    if (
      previous?.errorCode === "session_missing" &&
      binding?.state === "missing" &&
      previous.connectionId === binding.connectionId
    )
      return { kind: "restart" as const, binding: structuredClone(binding) };
  }
  return {
    kind: "ready" as const,
    queued,
    settings,
    selection,
    expectedBinding,
  };
}

interface Submission {
  input: QuestionInput;
  settings: AiSettings;
  robot: Robot;
  queued: boolean;
  supersededWriteId?: string;
}

export async function submitQuestion(
  { input, settings, robot, queued, supersededWriteId }: Submission,
  save: LocalDataController["commitScoped"],
  enqueue: SendQueue["enqueue"],
) {
  const { conversation, messageId, turnId } = input;
  const consumeDraft =
    !input.retry && input.draftKey
      ? {
          key: input.draftKey,
          text: input.text,
          referenceIds: [...(input.draftReferenceIds ?? [])],
          imageIds: input.imageIds,
          fileIds: input.files?.map((file) => file.id),
          supersededWriteId,
        }
      : undefined;
  if (queued) {
    const request = questionRequest(
      conversation,
      robot,
      settings,
      createQuestionMessage(input),
      turnId,
    );
    return {
      kind: "queued" as const,
      changes: await enqueue(request, consumeDraft),
    };
  }

  // 重试时由 recordQuestion 取原消息，提交与本次保存完全一致的快照。
  const saved = await save(
    (previous) => recordQuestion(previous, input, settings),
    { consumeDraft },
    (next) => {
      const target = next.conversations.find(
        (item) => item.id === conversation.id,
      )!;
      if (target.turns.find((item) => item.id === turnId)?.status !== "running")
        return undefined;
      const teacher = next.robots.find((item) => item.id === robot.id)!;
      const question = target.messages.find((item) => item.id === messageId)!;
      return questionRequest(target, teacher, settings, question, turnId, {
        restart: !!input.expectedBinding,
      });
    },
  );
  return {
    kind: "saved" as const,
    conversation: saved.conversations.find(
      (item) => item.id === conversation.id,
    )!,
  };
}

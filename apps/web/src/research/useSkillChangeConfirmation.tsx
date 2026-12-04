import { useEffect, useRef, useState } from "react";
import type {
  Conversation,
  QuestionResearchContext,
} from "@solvemate/contracts";
import { skillTrialChanged } from "./skill-dialogue";
import { SkillTrialDialog } from "./SkillTrialDialog";

function fingerprint(context: QuestionResearchContext) {
  return JSON.stringify([
    context.skillId,
    context.instructions.content,
    context.template.content,
  ]);
}

/** 测试按钮与正常发送共用同一个确认；只确认具体内容，不保存技能配置。 */
export function useSkillChangeConfirmation() {
  const accepted = useRef(
    new Map<string, { messageId?: string; content: string }>(),
  );
  const pending = useRef<{
    resolve: (choice: boolean | null) => void;
    prepare?: (fresh: boolean) => void | Promise<void>;
  } | null>(null);
  const [reason, setReason] = useState<"history" | "changed" | null>(null);
  useEffect(() => () => pending.current?.resolve(null), []);

  function previous(
    conversation: Conversation,
    context: QuestionResearchContext,
  ) {
    return conversation.messages.findLast(
      (message) =>
        message.role === "user" &&
        message.research?.skillId === context.skillId,
    );
  }
  function acknowledge(
    conversation: Conversation,
    context: QuestionResearchContext,
  ) {
    accepted.current.set(`${conversation.id}:${context.skillId}`, {
      messageId: previous(conversation, context)?.id,
      content: fingerprint(context),
    });
  }
  async function choose(
    conversation: Conversation | undefined,
    context: QuestionResearchContext | undefined,
    prepare?: (fresh: boolean) => void | Promise<void>,
  ): Promise<boolean | null> {
    if (!conversation || !context || !context.skillId) {
      await prepare?.(false);
      return false;
    }
    const message = previous(conversation, context);
    if (
      !message?.research ||
      !skillTrialChanged(
        context.skillId,
        {
          title: context.skillTitle ?? "",
          instructions: context.instructions.content,
          template: context.template.content,
        },
        conversation,
      )
    ) {
      await prepare?.(false);
      return false;
    }
    const confirmed = accepted.current.get(
      `${conversation.id}:${context.skillId}`,
    );
    const baseline =
      confirmed?.messageId === message.id
        ? confirmed.content
        : fingerprint(message.research);
    if (baseline === fingerprint(context)) {
      await prepare?.(false);
      return false;
    }
    return ask("changed", prepare);
  }
  function ask(
    reason: "history" | "changed",
    prepare?: (fresh: boolean) => void | Promise<void>,
  ): Promise<boolean | null> {
    if (pending.current) throw new Error("请先完成技能测试确认。");
    return new Promise((resolve) => {
      pending.current = { resolve, prepare };
      setReason(reason);
    });
  }
  async function attach(
    conversation: Conversation | undefined,
    prepare: (fresh: boolean) => void | Promise<void>,
  ) {
    if (conversation?.messages.length) return ask("history", prepare);
    await prepare(false);
    return false;
  }
  async function finish(choice: boolean | null) {
    if (choice !== null) await pending.current?.prepare?.(choice);
    pending.current?.resolve(choice);
    pending.current = null;
    setReason(null);
  }
  return {
    choose,
    attach,
    acknowledge,
    dialog: reason ? (
      <SkillTrialDialog
        reason={reason}
        onChoose={finish}
        onClose={() => finish(null)}
      />
    ) : null,
  };
}

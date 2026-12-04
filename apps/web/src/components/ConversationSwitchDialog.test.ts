import { describe, expect, it } from "vitest";
import { switchPrompt } from "./ConversationSwitchDialog";
import type { ServicePlan } from "../ai/service-selection";

const plan: ServicePlan = {
  selection: {
    connectionId: "deepseek-local",
    modelId: "model",
    reasoningEffort: "",
  },
  change: {
    fromConnectionId: "hermes-local",
    fromSessionId: "session",
    toConnectionId: "deepseek-local",
  },
  needsConfirmation: true,
  fromName: "Hermes",
  toName: "DSH",
};
describe("service change confirmation", () => {
  it("selection describes next send rather than immediate creation", () => {
    expect(switchPrompt({ kind: "service", plan })).toMatchObject({
      title: "切换服务？",
      consequence: "下一次发送消息时，将在 DSH 重建会话，并带入已有对话内容。",
      action: "确认切换",
    });
  });
  it("dispatch describes rebuilding before sending this message", () => {
    expect(switchPrompt({ kind: "send", plan })).toMatchObject({
      title: "重建会话并发送？",
      description: "此对话的会话属于 Hermes，本次使用 DSH。",
      consequence:
        "继续将在 DSH 重建会话，并带入已有对话内容，然后发送本次消息。",
      action: "继续发送",
    });
  });
});

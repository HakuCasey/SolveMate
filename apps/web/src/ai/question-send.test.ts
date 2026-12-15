import { expect, it, vi } from "vitest";
import { createInitialData } from "../data/catalog";
import { createConversation } from "../state/conversations";
import { recordQuestion } from "../state/questions";
import { skillFixture } from "../research/skills.test-support";
import { skillContext } from "../research/state";
import { LocalDataController } from "../storage/controller";
import { storeConversationDraft } from "../state/conversation-drafts";
import { DraftWrites } from "../storage/draft-writes";
import { aiSettings } from "./fixtures.test-support";
import { prepareQuestionSend, submitQuestion } from "./question-send";
import { servicePlan } from "./service-selection";

vi.mock("./service-selection", () => ({ servicePlan: vi.fn() }));

function fixture() {
  const data = createInitialData();
  const robot = data.robots.find((r) => r.id === data.defaultRobotId)!;
  const settings = aiSettings();
  const conversation = createConversation(data, null, robot.id, settings);
  data.conversations = [conversation];
  const input = {
    conversation,
    robotId: robot.id,
    messageId: "original",
    turnId: "attempt",
    text: "解释这个证明",
    references: [],
    createdAt: 1,
    research: skillContext(skillFixture()),
    draftKey: "conversation:" + conversation.id,
  };
  return { data, robot, settings, input };
}

it("队列暂停时单独发送草稿，取消切换不提交，生成中只排队且拒绝重试", async () => {
  const { data: fixtureData, robot, settings, input } = fixture();
  const plan = {
    selection: { connectionId: "hermes-local", modelId: "a" },
    change: {
      fromConnectionId: "deepseek-local",
      fromSessionId: "old",
      toConnectionId: "hermes-local",
    },
    needsConfirmation: true,
    fromName: "DSH",
    toName: "Hermes",
  };
  vi.mocked(servicePlan).mockResolvedValue(plan);
  const refresh = vi.fn(async () => settings);
  const confirm = vi.fn(async () => null);
  const item = {
    id: "waiting",
    revision: 1,
    submitted: 1,
    text: "等一下再发",
    references: [],
    readingContext: null,
  };
  const target = {
    conversation: input.conversation,
    robot,
    queue: { items: [item], paused: true },
  };
  expect(await prepareQuestionSend(target, refresh, confirm)).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  const queued = await prepareQuestionSend(
    { ...target, queue: { ...target.queue, paused: false } },
    refresh,
    confirm,
  );
  expect(queued).toMatchObject({ kind: "ready", queued: true });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(servicePlan).toHaveBeenCalledTimes(2);
  vi.mocked(servicePlan).mockResolvedValue({
    ...plan,
    needsConfirmation: false,
  });
  expect(await prepareQuestionSend(target, refresh, confirm)).toMatchObject({
    kind: "ready",
    queued: false,
  });
  const running = recordQuestion(fixtureData, input, settings).conversations[0];
  expect(
    await prepareQuestionSend(
      { ...target, conversation: running },
      refresh,
      confirm,
    ),
  ).toMatchObject({ queued: true });
  await expect(
    prepareQuestionSend(
      { ...target, conversation: running, retryMessageId: input.messageId },
      refresh,
      confirm,
    ),
  ).rejects.toThrow("正在生成");
});

it("重试原问题使用原技能，不消耗用户刚写的下一条草稿", async () => {
  const { data, robot, settings, input } = fixture();
  const saved = recordQuestion(data, input, settings);
  const conversation = saved.conversations[0];
  Object.assign(conversation.turns[0], {
    status: "failed",
    submissionStatus: "rejected",
  });
  const retry = {
    ...input,
    conversation,
    retry: true,
    turnId: "retry",
    text: "",
    research: undefined,
  };
  await submitQuestion(
    { input: retry, robot, settings, queued: false },
    async (change, options, prepare) => {
      const next = change(saved);
      expect(options?.consumeDraft).toBeUndefined();
      expect(prepare!(next)).toMatchObject({
        text: input.text,
        research: input.research,
        userMessageId: input.messageId,
      });
      return next;
    },
    vi.fn(),
  );
});

it("刚输入就发送，问题保存失败后仍能读取最新草稿和引用", async () => {
  const { data, robot, settings, input } = fixture();
  const writes = new DraftWrites();
  const draft = {
    text: input.text,
    research: input.research,
    references: [],
    files: [{ id: "a".repeat(32), name: "proof.txt", size: 3 }],
  };
  const controller = new LocalDataController({
    load: async () => data,
    save: vi.fn(),
    saveRecords: async (changes, options) => {
      if (options?.turn) throw new Error("提交失败");
      return changes;
    },
  });
  controller.initialize(data);
  writes.schedule(input.draftKey, async (draftWriteId) => {
    await controller.commitScoped(
      (current) => storeConversationDraft(current, input.draftKey, draft),
      { draftWriteId },
    );
  });
  const supersededWriteId = await writes.prepareSubmission(input.draftKey);
  const enqueue = vi.fn();
  await expect(
    submitQuestion(
      {
        input: { ...input, files: draft.files },
        robot,
        settings,
        queued: false,
        supersededWriteId,
      },
      controller.commitScoped,
      enqueue,
    ),
  ).rejects.toThrow("提交失败");
  const after = controller.readData()!;
  expect(after.drafts?.[input.draftKey]).toEqual(draft);
  expect(after.conversations[0].messages).toHaveLength(0);
  expect(enqueue).not.toHaveBeenCalled();
});

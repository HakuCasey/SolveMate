import { createStudyFixture } from "../data/__fixtures__/study";
import { describe, expect, it } from "vitest";
import { assertMetadata } from "@solvemate/contracts";
import { getCurrentContent } from "../data/catalog";
import { assertAppData } from "../data/validation";
import { createConversation, saveUnsentConversation } from "./conversations";
import { conversationDraftKey } from "./conversation-drafts";
import { recordQuestion, type QuestionInput } from "./questions";
import { aiSettings, aiTurn } from "../ai/fixtures.test-support";
import { mergeAiTurn } from "../ai/state";
import { makeReadingReference, noteReference } from "../reading/reference";

function fixture() {
  const data = createStudyFixture();
  const conversation = createConversation(data, null, "c-language-teacher");
  data.conversations = [conversation];
  const reference = makeReadingReference(
    data.selection,
    getCurrentContent(data.selection),
  );
  const input: QuestionInput = {
    conversation,
    robotId: "c-language-teacher",
    messageId: "question-1",
    turnId: "attempt-1",
    text: "为什么这样？",
    references: [reference],
    createdAt: 100,
  };
  return { data, conversation, input };
}

describe("save questions before requesting AI", () => {
  it("allows discussion of a title-only note while still rejecting empty selected text", () => {
    const { data, input } = fixture();
    const note = { ...data.noteLibrary!.notes[0], content: "" };
    const readingContext = noteReference(note);
    const saved = recordQuestion(
      data,
      { ...input, readingContext },
      aiSettings(),
    );
    expect(saved.conversations[0].turns[0].submissionStatus).toBe("pending");
    expect(saved.conversations[0].messages[0].readingContext).toEqual(
      readingContext,
    );
    expect(() => noteReference(note, " ")).toThrow("没有可引用的文字");
  });
  it("uses the checked selection for both sends and retries without changing native bindings", () => {
    const { data, conversation, input } = fixture();
    conversation.aiConfig = { connectionId: "hermes-local", modelId: "a" };
    conversation.bindings = [
      {
        conversationId: conversation.id,
        connectionId: "hermes-local",
        externalSessionId: "original",
        revision: 1,
        protocol: "acp",
        state: "bound",
      },
    ];
    const aiSelection = {
      connectionId: "deepseek-local",
      modelId: "a",
      reasoningEffort: "",
    };
    const sent = recordQuestion(data, { ...input, aiSelection }, aiSettings());
    expect(sent.conversations[0].aiConfig).toEqual(aiSelection);
    expect(sent.conversations[0].bindings).toEqual(conversation.bindings);
    sent.conversations[0].turns[0].status = "failed";
    sent.conversations[0].turns[0].submissionStatus = "rejected";
    const retry = recordQuestion(
      sent,
      { ...input, retry: true, turnId: "retry", aiSelection },
      aiSettings(),
    );
    expect(retry.conversations[0].messages).toHaveLength(1);
    expect(retry.conversations[0].turns.at(-1)?.connectionId).toBe(
      "deepseek-local",
    );
    expect(retry.conversations[0].messages[0].references).toEqual(
      input.references,
    );
    expect(retry.conversations[0].bindings).toEqual(conversation.bindings);
  });
  it("stores a reference-only conversation once and consumes only sent references", () => {
    const { data, conversation, input } = fixture();
    const draftKey = conversationDraftKey(conversation.id);
    const reference = {
      id: "original-reference",
      reference: input.references[0],
    };
    const later = { ...reference, id: "later-reference" };
    data.conversations = [];
    const content = { text: "", references: [reference] };
    const saved = saveUnsentConversation(data, conversation, content);
    assertAppData(saved);
    expect(saved.conversations).toHaveLength(1);
    expect(saved.conversations[0]).toMatchObject({
      id: conversation.id,
      messages: [],
      turns: [],
      binding: null,
    });
    expect(saveUnsentConversation(saved, conversation, content)).toBe(saved);
    expect(() =>
      saveUnsentConversation(saved, conversation, {
        ...content,
        text: "另一个窗口的输入",
      }),
    ).toThrow("当前输入已保留");
    saved.drafts = {
      [draftKey]: {
        text: "另一个窗口的新文字",
        references: [reference, later],
      },
    };
    const sent = recordQuestion(
      saved,
      {
        ...input,
        draftKey,
        draftReferenceIds: new Set([reference.id]),
      },
      null,
    );
    expect(sent.conversations).toHaveLength(1);
    expect(sent.conversations[0].id).toBe(conversation.id);
    expect(sent.drafts?.[draftKey]).toEqual({
      text: "另一个窗口的新文字",
      references: [later],
    });
    assertAppData(sent);
  });
  it("consumes only the submitted draft together with the recorded question", () => {
    const { data, input } = fixture();
    const draftKey = "ordinary-chat";
    data.drafts = {
      [draftKey]: { text: " " + input.text, references: [] },
      other: { text: "另一份草稿", references: [] },
    };
    const result = recordQuestion(data, { ...input, draftKey }, null);
    expect(result.drafts).toEqual({ other: data.drafts.other });
    expect(result.conversations[0].messages[0].content).toBe(input.text);
    expect(data.drafts[draftKey].text).toBe(" " + input.text);
    data.drafts[draftKey] = { text: "另一窗口的新输入", references: [] };
    expect(recordQuestion(data, { ...input, draftKey }, null).drafts).toEqual(
      data.drafts,
    );
  });
  it("keeps the question start time through server acceptance, streaming and recovery", () => {
    const { data, input } = fixture();
    let saved = recordQuestion(data, input, aiSettings());
    const accepted = aiTurn({
      id: input.turnId,
      conversationId: input.conversation.id,
      userMessageId: input.messageId,
      startedAt: 4000,
    });
    for (const snapshot of [
      accepted,
      {
        ...accepted,
        revision: 2,
        status: "completed" as const,
        completedAt: 5000,
      },
      accepted,
    ]) {
      saved = mergeAiTurn(saved, snapshot);
      expect(saved.conversations[0].turns[0].startedAt).toBe(input.createdAt);
    }
    expect(saved.conversations[0].turns[0].status).toBe("completed");
  });
  it("saves a new question and its references even with no AI connection, without inventing a connection", () => {
    const { data, input } = fixture();
    data.conversations = [];
    const saved = recordQuestion(data, { ...input, create: true }, null);
    const conversation = saved.conversations[0];
    expect(conversation.messages[0]).toMatchObject({
      id: input.messageId,
      content: input.text,
      references: input.references,
    });
    expect(conversation.turns[0]).toMatchObject({
      status: "failed",
      submissionStatus: "rejected",
      connectionId: null,
      snapshot: null,
      dispatch: null,
    });
    expect(conversation.turns[0].error).toContain("配置 AI");
    assertAppData(saved);
    expect(() =>
      assertMetadata("SessionTurn", {
        ...conversation.turns[0],
        status: "running",
      }),
    ).toThrow();
  });
  it.each(["disconnected", "missing-model", "deleted-connection"])(
    "appends a saved message when AI is %s",
    (kind) => {
      const { data, input } = fixture(),
        settings = aiSettings();
      const connection = settings.connections[0];
      data.conversations[0].aiConfig = {
        connectionId: connection.id,
        modelId: "a",
      };
      if (kind === "disconnected") connection.state = "disconnected";
      if (kind === "missing-model") connection.detection.models = [];
      if (kind === "deleted-connection") {
        settings.connections = [];
        settings.deletedConnectionIds = [connection.id];
      }
      const saved = recordQuestion(data, input, settings);
      expect(saved.conversations[0].messages).toHaveLength(1);
      expect(saved.conversations[0].turns[0].status).toBe("failed");
      expect(saved.conversations[0].aiConfig).toEqual(
        data.conversations[0].aiConfig,
      );
      expect(data.conversations[0].messages).toHaveLength(0);
      assertAppData(saved);
    },
  );
  it("retries the original message after configuration recovers, preserving text, time and references", () => {
    const { data, input } = fixture();
    const first = recordQuestion(data, input, null);
    const second = recordQuestion(
      first,
      {
        ...input,
        retry: true,
        turnId: "retry-1",
        createdAt: 200,
        text: "不能替换原问题",
        references: [],
      },
      aiSettings(),
    );
    const conversation = second.conversations[0];
    expect(conversation.messages).toHaveLength(1);
    expect(conversation.messages[0]).toMatchObject({
      id: input.messageId,
      content: input.text,
      createdAt: 100,
      references: input.references,
      turnId: "retry-1",
    });
    expect(conversation.turns.at(-1)?.status).toBe("running");
    const result = mergeAiTurn(
      second,
      aiTurn({
        id: "retry-1",
        conversationId: conversation.id,
        userMessageId: input.messageId,
        text: input.text,
        references: input.references,
        status: "completed",
        content: "解释如下。",
      }),
    );
    expect(
      result.conversations[0].messages.filter((item) => item.role === "user"),
    ).toHaveLength(1);
    expect(
      result.conversations[0].messages.filter(
        (item) => item.role === "assistant",
      ),
    ).toHaveLength(1);
    assertAppData(result);
  });
  it("places a retry reply after the original question even when later questions were saved", () => {
    const { data, input } = fixture();
    const first = recordQuestion(data, input, null);
    const second = recordQuestion(
      first,
      {
        ...input,
        messageId: "question-2",
        turnId: "attempt-2",
        text: "另一个问题",
        createdAt: 200,
      },
      null,
    );
    const retry = recordQuestion(
      second,
      {
        ...input,
        retry: true,
        turnId: "retry-1",
        createdAt: 300,
      },
      aiSettings(),
    );
    const result = mergeAiTurn(
      retry,
      aiTurn({
        id: "retry-1",
        conversationId: input.conversation.id,
        userMessageId: input.messageId,
        startedAt: 300,
        completedAt: 400,
        lastActivityAt: 400,
        status: "completed",
        content: "原问题的回复",
      }),
    );
    expect(result.conversations[0].messages.map((item) => item.id)).toEqual([
      "question-1",
      "assistant-1",
      "question-2",
    ]);
    expect(() =>
      recordQuestion(
        result,
        { ...input, retry: true, turnId: "retry-2" },
        aiSettings(),
      ),
    ).toThrow("已有回复");
  });
  it("does not repeat an unknown submission or resurrect a missing conversation", () => {
    const { data, input } = fixture();
    const saved = recordQuestion(data, input, aiSettings());
    saved.conversations[0].turns[0].status = "interrupted";
    saved.conversations[0].turns[0].submissionStatus = "uncertain";
    expect(() =>
      recordQuestion(
        saved,
        { ...input, retry: true, turnId: "retry" },
        aiSettings(),
      ),
    ).toThrow("先重新查询");
    expect(() =>
      recordQuestion({ ...data, conversations: [] }, input, null),
    ).toThrow("原对话已删除");
    expect(() =>
      recordQuestion(
        { ...data, conversations: [] },
        { ...input, retry: true },
        null,
      ),
    ).toThrow();
  });
  it("keeps archived conversations read-only and makes the same saved intent idempotent", () => {
    const { data, input } = fixture();
    const first = recordQuestion(data, input, null);
    expect(recordQuestion(first, input, null)).toBe(first);
    first.conversations[0].status = "archived";
    expect(() => recordQuestion(first, input, null)).toThrow("归档");
  });
});

describe("fixed linked-page snapshots", () => {
  it("saves the linked page separately from four optional fragments and retries the original snapshot", () => {
    const { data, input } = fixture();
    const context = { ...input.references[0], quoteKind: "page" as const };
    const saved = recordQuestion(
      data,
      { ...input, readingContext: context },
      null,
    );
    const changed = {
      ...context,
      content: "不能替换的其他页",
      selection: { ...context.selection!, pageNumber: 8 },
    };
    const retried = recordQuestion(
      saved,
      { ...input, retry: true, turnId: "retry-page", readingContext: changed },
      aiSettings(),
    );
    expect(retried.conversations[0].messages[0].readingContext).toEqual(
      context,
    );
    expect(retried.conversations[0].selection).toEqual(context.selection);
    expect(retried.conversations[0].messages[0].references).toEqual(
      input.references,
    );
    assertAppData(retried);
  });
  it("keeps a PDF page fixed on retry without an extracted text snapshot", () => {
    const { data, input } = fixture();
    const context = {
      ...input.references[0],
      content: "",
      quoteKind: "page" as const,
    };
    const saved = recordQuestion(
      data,
      { ...input, readingContext: context },
      aiSettings(),
    );
    expect(saved.conversations[0].turns[0].status).toBe("running");
    saved.conversations[0].turns[0].status = "failed";
    saved.conversations[0].turns[0].submissionStatus = "rejected";
    const retried = recordQuestion(
      saved,
      {
        ...input,
        retry: true,
        turnId: "retry-context",
        readingContext: {
          ...context,
          material: { ...context.material!, pageNumber: 9 },
        },
      },
      aiSettings(),
    );
    expect(retried.conversations[0].messages[0].readingContext).toEqual(
      context,
    );
    assertAppData(retried);
  });
  it("submits a specified page range without requiring extracted text", () => {
    const { data, input } = fixture();
    const pageNumbers = [5, 6, 7, 8] as [number, ...number[]];
    const context = {
      title: "高等数学示例教材 · 第 5–8 页",
      content: "",
      pageNumbers,
      selection: null,
      material: {
        materialId: "calculus:textbooks:B001",
        contentVersion: "example-1",
        pageNumber: 5,
      },
      quoteKind: "page" as const,
    };
    const saved = recordQuestion(
      data,
      { ...input, readingContext: context },
      aiSettings(),
    );
    expect(saved.conversations[0].turns[0]).toMatchObject({
      status: "running",
      submissionStatus: "pending",
    });
    expect(saved.conversations[0].messages[0].readingContext).toEqual(context);
    assertAppData(saved);
  });
});

it("preserves a question with an unsupported reference and does not queue an AI request", () => {
  const { data, input } = fixture();
  const selection = {
    courseId: "calculus",
    version: "example-1",
    itemId: "B001",
    kind: "textbooks" as const,
  };
  const readingContext = {
    ...input.references[0],
    selection,
    material: undefined,
    content: "旧章节正文",
  };
  const result = recordQuestion(
    data,
    { ...input, readingContext },
    aiSettings(),
  );
  expect(result.conversations[0].messages[0].content).toBe(input.text);
  expect(result.conversations[0].messages[0].readingContext).toEqual(
    readingContext,
  );
  expect(result.conversations[0].turns[0]).toMatchObject({
    status: "failed",
    submissionStatus: "rejected",
    error: "当前版本已不支持该引用方式",
  });
  assertAppData(result);
});

it("rejects a stale confirmation without changing the question or binding", () => {
  const { data, input, conversation } = fixture();
  const binding = {
    conversationId: conversation.id,
    connectionId: "deepseek-local",
    externalSessionId: "original-native",
    state: "missing" as const,
    protocol: "acp" as const,
    revision: 3,
  };
  conversation.aiConfig = { connectionId: binding.connectionId, modelId: "a" };
  conversation.bindings = [binding];
  conversation.binding = null;
  const before = structuredClone(data);
  expect(() =>
    recordQuestion(
      data,
      { ...input, expectedBinding: { ...binding, revision: 2 } },
      aiSettings(),
    ),
  ).toThrow("原会话状态已变化");
  expect(data).toEqual(before);
  conversation.aiConfig.connectionId = "hermes-local";
  expect(() =>
    recordQuestion(data, { ...input, expectedBinding: binding }, aiSettings()),
  ).toThrow("原会话状态已变化");
});

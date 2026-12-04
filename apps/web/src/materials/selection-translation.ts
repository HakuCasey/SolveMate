export const translationLanguages = {
  zh: "简体中文",
  en: "英语",
  ja: "日语",
  ru: "俄语",
} as const;
export const maxTranslationLength = 4000;

type Language = keyof typeof translationLanguages;
export type TranslationInput = {
  text: string;
  sourceLanguage: Language | "auto";
  targetLanguage: Language;
  mode: "ordinary" | "professional";
};
type Translate = (
  input: TranslationInput,
  signal: AbortSignal,
) => Promise<string>;
type TranslationState = {
  input: TranslationInput;
  result: string;
  resultKey: string | null;
  pending: boolean;
  error: string;
  notice: string;
};

function requestKey({
  text,
  sourceLanguage,
  targetLanguage,
  mode,
}: TranslationInput) {
  return JSON.stringify([text.trim(), sourceLanguage, targetLanguage, mode]);
}

export function needsTranslation({ input, resultKey }: TranslationState) {
  return requestKey(input) !== resultKey;
}

async function fetchTranslation(input: TranslationInput, signal: AbortSignal) {
  const deadline = AbortSignal.timeout(24000);
  const startedAt = Date.now();
  function report(error: DataRequestError) {
    operations.recordDiagnosticFailure(
      { key: "translation:connection", label: "选段翻译" },
      startedAt,
      error,
    );
    return error;
  }
  let response: Response;
  try {
    response = await fetch("/local-api/v1/translations", {
      method: "POST",
      headers: {
        "X-SolveMate-Client": "web",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
      cache: "no-store",
      signal: AbortSignal.any([signal, deadline]),
    });
  } catch {
    signal.throwIfAborted();
    throw report(
      deadline.aborted
        ? new DataRequestError(
            "等待本机翻译超时，请重试。",
            "translation_local_timeout",
          )
        : new DataRequestError(
            "无法连接本机翻译接口，请确认应用仍在运行。",
            "translation_local_unavailable",
          ),
    );
  }
  const result: { text?: unknown; detail?: unknown; code?: unknown } | null =
    await response.json().catch(() => null);
  signal.throwIfAborted();
  if (deadline.aborted)
    throw report(
      new DataRequestError(
        "等待本机翻译超时，请重试。",
        "translation_local_timeout",
      ),
    );
  if (!response.ok) {
    if (
      typeof result?.code === "string" &&
      result.code.startsWith("translation_") &&
      typeof result.detail === "string"
    )
      throw new DataRequestError(result.detail, result.code, response.status);
    throw report(
      new DataRequestError(
        response.status === 403
          ? "本机翻译接口拒绝访问，请确认从应用页面打开后重试。"
          : "本机翻译接口无法响应，请确认应用仍在运行。",
        "translation_local_http_error",
        response.status,
      ),
    );
  }
  if (typeof result?.text !== "string" || !result.text.trim())
    throw report(
      new DataRequestError(
        "未收到译文，请重试。",
        "translation_local_invalid_response",
      ),
    );
  return result.text;
}

/** 每个选区气泡持有自己的请求和译文，关闭时释放。 */
export class SelectionTranslation {
  private state: TranslationState;
  private readonly results = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private active: AbortController | null = null;
  private submittedText: string;
  private closed = false;

  constructor(
    text: string,
    private readonly translate: Translate = fetchTranslation,
  ) {
    this.submittedText = text.trim();
    this.state = {
      input: {
        text,
        sourceLanguage: "auto",
        targetLanguage: "zh",
        mode: "ordinary",
      },
      result: "",
      resultKey: null,
      pending: false,
      error: "",
      notice: "",
    };
  }

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };

  private update(change: Partial<TranslationState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  editSource(text: string) {
    this.update({
      input: { ...this.state.input, text },
      error: "",
      notice: "",
    });
  }

  editResult(result: string) {
    const { resultKey, pending } = this.state;
    if (pending || resultKey === null) return;
    this.results.set(resultKey, result);
    this.update({ result, notice: "" });
  }

  changeOptions(options: Partial<Omit<TranslationInput, "text">>) {
    if (this.active) return;
    const input = { ...this.state.input, ...options };
    if (requestKey(input) === requestKey(this.state.input)) return;
    this.update({ input, error: "", notice: "" });
    // 编辑原文期间等用户确认，避免选择语言时无意提交半段文字。
    if (input.text.trim() === this.submittedText) void this.submit(false);
  }

  async submit(explicit = true) {
    if (this.closed || this.active) return;
    const input = { ...this.state.input, text: this.state.input.text.trim() };
    const key = requestKey(input);
    if (key === this.state.resultKey) {
      if (explicit)
        this.update({ error: "", notice: "请修改原文后点击重新翻译。" });
      return;
    }
    if (!input.text || input.text.length > maxTranslationLength) {
      this.update({ error: "请输入 1–4000 个字符的原文。", notice: "" });
      return;
    }
    this.submittedText = input.text;
    const cached = this.results.get(key);
    if (cached !== undefined) {
      this.update({ result: cached, resultKey: key, error: "", notice: "" });
      return;
    }
    const controller = new AbortController();
    this.active = controller;
    this.update({ pending: true, error: "", notice: "" });
    try {
      const result = await this.translate(input, controller.signal);
      if (controller.signal.aborted) return;
      this.results.set(key, result);
      this.update({ result, resultKey: key });
    } catch (error) {
      if (!controller.signal.aborted)
        this.update({
          error: error instanceof Error ? error.message : "翻译失败，请重试。",
        });
    } finally {
      if (this.active === controller) {
        this.active = null;
        this.update({ pending: false });
      }
    }
  }

  stop() {
    if (!this.abort()) return;
    this.update({ pending: false, error: "", notice: "已停止翻译。" });
  }

  close() {
    this.closed = true;
    this.abort();
  }

  private abort() {
    const controller = this.active;
    this.active = null;
    controller?.abort();
    return !!controller;
  }
}
import { operations } from "../operations/store";
import { DataRequestError } from "../refresh/errors";

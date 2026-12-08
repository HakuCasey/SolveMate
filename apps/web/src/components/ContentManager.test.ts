import { SidebarLayout } from "./SidebarLayout";
import type { PersonalMaterials } from "../materials/useMaterials";
import { materialFixtures } from "../content/library.test-support";
import { createInitialData } from "../data/catalog";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as contentSettings from "../content/settings";
afterEach(() => vi.restoreAllMocks());
import { OfficialLibrary } from "../content/library";
import { ContentManager } from "./ContentManager";
import { makeSnapshot } from "../content/storage";
import { packageFixture } from "../content/fixtures.test-support";
import { readPackage } from "../content/package";
import type { RemoteCourse, UpdateResponse } from "../content/contracts";
import type { OfficialContent } from "../content/useOfficialContent";

function render(
  snapshot = makeSnapshot(),
  updates: Record<string, UpdateResponse> = {},
  hasLocalFiles = true,
  remote: RemoteCourse[] = [],
  transfer: OfficialContent["transfer"] = null,
  feedback: {
    url?: string;
    connectionError?: string;
    skillConnectionError?: string;
    skillOperationError?: string;
    query?: string;
  } = {},
) {
  vi.spyOn(contentSettings, "useContentServiceUrl").mockReturnValue(
    feedback.url,
  );
  const content: OfficialContent = {
    snapshot,
    readSnapshot: () => snapshot,
    reloadLocal: async () => snapshot,
    ready: true,
    loadError: "",
    remote,
    updates,
    checking: false,
    checkedAt: 1,
    connectionError: feedback.connectionError ?? "",
    transfer,
    refresh: async () => undefined,
    install: async () => null,
    cancel: () => undefined,
  };
  return renderToStaticMarkup(
    createElement(SidebarLayout, {
      className: "workspace",
      children: createElement(ContentManager, {
        favorites: {
          has: () => false,
          control: () => ({ selected: false, busy: false, onToggle: () => {} }),
          error: "",
          refresh: async () => {},
        },
        query: feedback.query ?? "",
        onQuery: () => {},
        onSaveContentService: async () => {},
        content,
        skills: {
          items: [],
          remote: [],
          checking: false,
          error:
            feedback.skillOperationError || feedback.skillConnectionError || "",
          connectionError: feedback.skillConnectionError ?? "",
          operationError: feedback.skillOperationError ?? "",
          busy: null,
          copy: async () => crypto.randomUUID(),
          refresh: async () => {},
          reorder: async () => createInitialData(),
          save: async () => createInitialData(),
          saveDraft: async () => createInitialData(),
          saveDraftAsNew: async () => crypto.randomUUID(),
          discardDraft: async () => createInitialData(),
          select: async () => createInitialData(),
          rename: async () => createInitialData(),
          remove: async () => createInitialData(),
          download: async () => createInitialData(),
        },
        onUseSkill: async () => {},
        library: new OfficialLibrary(
          snapshot,
          {
            materials: materialFixtures(snapshot.activeCourses).map((item) => ({
              ...item,
              availability: {
                originalAvailable: hasLocalFiles,
                readerAvailable: hasLocalFiles,
                error: null,
              },
              updatedAt:
                snapshot.installed.find(
                  (saved) => saved.courseId === item.subjectId,
                )?.installedAt ?? 0,
            })),
          },
          remote,
          updates,
        ),
        operation: { busy: false, error: "" },
        onInstall: async () => false,
        onRead: async () => undefined,
        materials: {
          items: materialFixtures(snapshot.activeCourses),
          busy: "",
          error: "",
        } as PersonalMaterials,
      }),
    }),
  );
}

describe("official material cards", () => {
  it("announces newer content while retaining reading actions for the saved version", async () => {
    const before = await packageFixture();
    const next = await packageFixture("", { pdf: true });
    const course = await readPackage(before.manifest, before.archive);
    const snapshot = makeSnapshot(
      [
        {
          ...before,
          course,
          courseId: course.id,
          version: course.version,
          installedAt: 1,
        },
      ],
      [{ courseId: course.id, version: course.version }],
    );
    const html = render(snapshot, {
      [course.id]: {
        course_id: course.id,
        current_version: course.version,
        latest: next.manifest,
        status: "update_available",
        update_available: true,
      },
    });
    expect(html).not.toContain("项内容可更新");
    expect(html).toContain("检查更新");
    expect(html).toContain('aria-label="更新资料"');
    expect(html).toContain('aria-label="打开资料"');
    expect(
      snapshot.activeCourses.find((item) => item.id === course.id)?.version,
    ).toBe(before.manifest.version);
  });

  it("keeps transfer progress, cancellation and errors on the matching card", () => {
    const snapshot = makeSnapshot();
    const material = materialFixtures(snapshot.activeCourses)[0];
    const transfer = {
      courseId: snapshot.activeCourses[0].id,
      materialId: material.id,
      phase: "downloading" as const,
      received: 25,
      total: 100,
      message: "",
    };
    const downloading = render(snapshot, {}, false, [], transfer);
    expect(downloading).toContain("正在下载 25%");
    expect(downloading.match(/aria-label="取消下载"/g)).toHaveLength(1);
    const saving = render(snapshot, {}, false, [], {
      ...transfer,
      phase: "saving",
    });
    expect(saving).toContain("正在保存…");
    expect(saving).not.toContain('aria-label="取消下载"');
    const failed = render(snapshot, {}, false, [], {
      ...transfer,
      phase: "error",
      message: "网络连接已断开，请重试。",
    });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("网络连接已断开，请重试。");
    expect(failed).not.toContain('aria-label="取消下载"');
    expect(failed.match(/aria-label="下载资料"/g)).toHaveLength(2);
  });

  it("shows material names and subject tags, with download actions before saving", () => {
    const html = render(makeSnapshot(), {}, false);
    expect(html).toContain('aria-label="高等数学示例教材"');
    expect(html).toContain('aria-label="C 语言示例教材"');
    expect(html).not.toContain("24 道题目，包含答案和讲解。");
    expect(html).not.toContain("12 道题目，包含答案和讲解。");
    expect(html).not.toContain("每节包含概念、使用条件、例题推导和易错点");
    expect(html).toMatch(
      /aria-label="标签"[^>]*><span[^>]*>资料<\/span><span[^>]*>高等数学<\/span>/,
    );
    expect(html).not.toContain("尚未下载");
    expect(html.match(/aria-label="下载资料"/g)).toHaveLength(2);
    expect(html).not.toContain('aria-label="打开资料"');
    expect(html).not.toContain("example-1");
  });
  it("keeps saved reading actions without showing publication or local save dates", async () => {
    const { archive, manifest } = await packageFixture();
    const course = await readPackage(manifest, archive);
    const html = render(
      makeSnapshot(
        [
          {
            courseId: course.id,
            version: manifest.version,
            manifest,
            archive,
            course,
            installedAt: Date.UTC(2026, 10, 12, 8),
          },
        ],
        [{ courseId: course.id, version: manifest.version }],
      ),
      {},
      true,
      [
        {
          ...manifest.course,
          latest_version: "f".repeat(64),
          versions: [manifest.version, "f".repeat(64)],
          publication_dates: {
            [manifest.version]: {
              textbooks: "2026-11-05",
            },
            ["f".repeat(64)]: {
              textbooks: "2026-11-28",
            },
          },
        },
      ],
    );
    expect(html).not.toContain("社区更新");
    expect(html).not.toContain('dateTime="2026-11-05"');
    expect(html).not.toContain('dateTime="2026-11-06"');
    expect(html).not.toContain("2026-11-28");
    expect(html).not.toContain("2026-11-27");
    expect(html).not.toContain("2026-11-12");
    expect(html).not.toContain("日期未知");
    expect(html).toContain('aria-label="打开资料"');
    expect(html.match(/aria-label="打开资料"/g)).toHaveLength(2);
    expect(html).not.toContain(manifest.version.slice(0, 8));
    expect(html).not.toContain(manifest.course.release);
  });
});

describe("community feedback", () => {
  it("does not show address instructions for a working custom service or empty search", () => {
    const html = render(makeSnapshot(), {}, true, [], null, {
      url: "https://custom.example/community",
      query: "不存在的内容xyz",
    });
    expect(html).toContain("没有找到相关内容");
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("当前内容服务");
    expect(html).not.toContain("custom.example");
  });
  it("offers retry for preset failures while retaining the existing cards", () => {
    const html = render(makeSnapshot(), {}, true, [], null, {
      url: contentSettings.PUBLIC_CONTENT_SERVICE_URL + "/",
      connectionError: "HTTP 503 details",
      skillConnectionError: "Failed to fetch",
    });
    expect(html).toContain("当前网络无法访问");
    expect(html).toContain(contentSettings.PUBLIC_CONTENT_SERVICE_URL);
    expect(html).toContain("请检查网络后重试");
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="高等数学示例教材"');
    expect(html).not.toContain("没有找到相关内容");
    expect(html).not.toContain("HTTP 503 details");
    expect(html).not.toContain("使用此地址并重试");
  });
  it("states both where to change an unavailable custom address and the exact replacement", () => {
    const html = render(makeSnapshot(), {}, true, [], null, {
      url: "https://custom.example/community",
      skillConnectionError: "invalid catalog",
      query: "不存在的内容xyz",
    });
    expect(html).toContain("https://custom.example/community");
    expect(html).toContain("右上角「社区设置」");
    expect(html).toContain(contentSettings.PUBLIC_CONTENT_SERVICE_URL);
    expect(html).toContain("使用此地址并重试");
    expect(html).not.toContain("没有找到相关内容");
  });
  it("keeps skill operation failures separate from catalog access failures", () => {
    const html = render(makeSnapshot(), {}, true, [], null, {
      skillOperationError: "技能文件校验失败，请重试。",
    });
    expect(html).toContain("技能文件校验失败，请重试。");
    expect(html).not.toContain("当前网络无法访问");
    expect(html).not.toContain("使用此地址并重试");
  });
});

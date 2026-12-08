import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppData, SkillDraft, TeachingSkill } from "@solvemate/contracts";
import { ContentApi } from "../content/api";
import { contentApiBase, useContentServiceUrl } from "../content/settings";
import { operations } from "../operations/store";
import { userCache } from "../storage/local-client";
import { logError } from "../logger";
import { moveEntries, type EntryMove } from "../state/entry-order";
import { parseSkills, type RemoteSkill } from "./catalog";
import {
  installSkill,
  changeResearch,
  renameSkill,
  removeSkill,
  researchWorkspace,
  saveSkill,
  saveSkillDraft,
  saveSkillDraftAsNew,
  discardSkillDraft,
  selectSkill,
  createSkillDraft,
} from "./state";
/** 页面只读共享技能目录；下载完整校验后一次提交，失败不替换已有技能。 */
export function useTeachingSkills(
  data: AppData | null,
  commit: (change: (data: AppData) => AppData) => Promise<AppData>,
) {
  const configuredServiceUrl = useContentServiceUrl();
  const apiBase = contentApiBase(configuredServiceUrl);
  const api = useMemo(() => new ContentApi(apiBase), [apiBase]);
  const [remoteCatalog, setRemoteCatalog] = useState<{
      serviceUrl: string;
      items: RemoteSkill[];
    }>({ serviceUrl: "", items: [] }),
    [checking, setChecking] = useState(false),
    [error, setError] = useState(""),
    [connectionError, setConnectionError] = useState(""),
    [busy, setBusy] = useState<string | null>(null);
  const remote =
    remoteCatalog.serviceUrl === apiBase ? remoteCatalog.items : [];
  const catalogCacheKey = `official-skills-catalog:${apiBase}`;
  const generation = useRef(0);
  const lock = useRef(false);
  useEffect(() => {
    let alive = true;
    const initial = generation.current;
    void userCache
      .get(catalogCacheKey)
      .then((value) => {
        if (alive && value && initial === generation.current)
          setRemoteCatalog({ serviceUrl: apiBase, items: parseSkills(value) });
      })
      .catch((e) => logError("Failed to read cached skill catalog.", e));
    return () => {
      alive = false;
    };
  }, [apiBase, catalogCacheKey]);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setChecking(true);
    setConnectionError("");
    try {
      const skills = await api.skills();
      if (request !== generation.current) return;
      setRemoteCatalog({ serviceUrl: apiBase, items: skills });
      void userCache
        .put(catalogCacheKey, { tools: skills })
        .catch((e) => logError("Failed to cache skill catalog.", e));
    } catch (e) {
      if (request === generation.current) {
        logError("Failed to read community skill catalog.", e);
        setConnectionError(
          e instanceof Error ? e.message : "技能目录读取失败，请重试。",
        );
      }
    } finally {
      if (request === generation.current) setChecking(false);
    }
  }, [api, apiBase, catalogCacheKey]);
  const run = async <T>(
    id: string,
    label: string,
    action: () => Promise<T>,
  ) => {
    if (lock.current) throw new Error("正在处理技能，请稍后再试。");
    lock.current = true;
    setBusy(id);
    setError("");
    try {
      return await operations.run(
        {
          key: `teaching-skill:${id}`,
          label,
          targetId: id,
          guidance: "请返回技能列表重试。",
        },
        action,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "技能操作失败，请重试。");
      throw e;
    } finally {
      lock.current = false;
      setBusy(null);
    }
  };
  return {
    items: data ? researchWorkspace(data).skills : [],
    remote,
    checking,
    error: error || connectionError,
    connectionError,
    operationError: error,
    busy,
    refresh,
    reorder: (move: EntryMove) =>
      run(move.id, "调整教研技能顺序", () =>
        commit((data) => {
          const { skills } = researchWorkspace(data);
          const source = skills.find((skill) => skill.id === move.id)?.source;
          const reordered = moveEntries(
            skills,
            move,
            skills.filter((skill) => skill.source === source),
          );
          return reordered === skills
            ? data
            : changeResearch(data, { skills: reordered });
        }),
      ),
    save: (skill: TeachingSkill) =>
      run(skill.id, "保存教研技能", () => commit((d) => saveSkill(d, skill))),
    saveDraft: (id: string, draft: SkillDraft, confirmed?: TeachingSkill) =>
      run(id, "保存技能", () =>
        commit((d) => saveSkillDraft(d, id, draft, confirmed)),
      ),
    saveDraftAsNew: (id: string, draft: SkillDraft) => {
      const nextId = crypto.randomUUID();
      return run(id, "另存技能", async () => {
        await commit((data) => saveSkillDraftAsNew(data, id, draft, nextId));
        return nextId;
      });
    },
    discardDraft: (id: string, draft: SkillDraft) =>
      run(id, "放弃技能修改", () =>
        commit((data) => discardSkillDraft(data, id, draft)),
      ),
    copy: (id: string) => {
      const nextId = crypto.randomUUID();
      return run(id, "复制技能", async () => {
        await commit((data) => createSkillDraft(data, nextId, id));
        return nextId;
      });
    },
    select: (id: string | null, expected?: TeachingSkill) =>
      run(id ?? "no-skill", "选择教研技能", () =>
        commit((d) => selectSkill(d, id, expected)),
      ),
    rename: (id: string, title: string, expectedTitle: string) =>
      run(id, "重命名教研技能", () =>
        commit((d) => renameSkill(d, id, title, expectedTitle)),
      ),
    remove: (id: string) =>
      run(id, "删除教研技能", () => commit((d) => removeSkill(d, id))),
    download: (entry: RemoteSkill) =>
      run(entry.id, "下载教研技能", async () => {
        const skill = await api.downloadSkill(entry);
        return commit((d) => installSkill(d, skill));
      }),
  };
}
export type TeachingSkills = ReturnType<typeof useTeachingSkills>;

import { assertMetadata, type TeachingSkill } from "@solvemate/contracts";
import {
  ContentError,
  digest,
  items,
  record,
  text,
} from "../content/contracts";

export interface RemoteSkill {
  id: string;
  title: string;
  description: string;
  latest_version: string;
  updatedAt: number;
}
/** 远端目录和离线已安装技能按稳定编号合并，不另存安装状态。 */
export function officialSkillCatalog(
  remote: RemoteSkill[],
  items: TeachingSkill[],
): RemoteSkill[] {
  return [
    ...remote,
    ...items
      .filter(
        (t) => t.source === "official" && !remote.some((r) => r.id === t.id),
      )
      .map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        updatedAt: t.updatedAt,
        latest_version: t.version ?? "",
      })),
  ];
}
export function parseSkills(value: unknown): RemoteSkill[] {
  const result = items(record(value).tools).map((value) => {
    const row = record(value),
      id = text(row.id);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))
      throw new ContentError("技能编号无效。");
    return {
      id,
      title: text(row.title),
      description: text(row.description),
      latest_version: digest(row.latest_version),
      updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
    };
  });
  if (new Set(result.map((t) => t.id)).size !== result.length)
    throw new ContentError("技能目录包含重复编号。");
  return result;
}
export async function decodeSkill(
  bytes: Uint8Array,
  entry: RemoteSkill,
): Promise<TeachingSkill> {
  const hash = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)),
    ),
  )
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
  if (hash !== entry.latest_version)
    throw new ContentError("技能校验失败，原有版本未被替换。");
  const value = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  );
  const skill = decodePublishedSkill(value, hash);
  if (
    skill.id !== entry.id ||
    skill.source !== "official" ||
    skill.title !== entry.title
  )
    throw new ContentError("技能内容与目录不一致，原有版本未被替换。");
  return skill;
}

/** 已公开的社区包以原始字节校验，读入后映射到当前技能结构。 */
export function decodePublishedSkill(
  value: unknown,
  version: string,
): TeachingSkill {
  const { skill: instructions, ...fields } = record(value);
  const skill: unknown = { ...fields, instructions, version };
  assertMetadata("TeachingSkill", skill);
  return skill as TeachingSkill;
}

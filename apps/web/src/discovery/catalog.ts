import {
  ContentError,
  digest,
  identifier,
  items,
  record,
  text,
} from "../content/contracts";

export const kindLabels = {
  competition: "竞赛",
  project: "项目计划",
  course: "课程",
  skill: "技能",
  harness: "Harness",
  website: "网站",
} as const;
export type ResourceKind = keyof typeof kindLabels;
export interface DiscoveryCategory {
  id: string;
  title: string;
  icon: "trophy" | "graduation" | "sparkles" | "microscope";
}
export interface DiscoverySchedule {
  edition: string;
  starts_at: string | null;
  ends_at: string | null;
  registration_deadline: string | null;
}
export interface DiscoveryResource {
  id: string;
  categories: string[];
  title: string;
  publisher: string;
  description: string;
  kind: ResourceKind;
  tags: string[];
  url: string;
  schedule: DiscoverySchedule | null;
}
export interface DiscoveryEntry extends DiscoveryResource {
  source_url: string;
  verified_on: string;
}
export interface DiscoveryCatalog {
  schema_version: 1;
  updated_on: string;
  categories: DiscoveryCategory[];
  entries: DiscoveryEntry[];
}
function invalid(): never {
  throw new ContentError("发现目录格式不正确，未替换原有内容。");
}
function short(value: unknown, max = 160) {
  const result = text(value);
  if (result.length > max) invalid();
  return result;
}
export function externalUrl(value: unknown) {
  const result = short(value, 2048);
  try {
    const url = new URL(result);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      /\s/.test(result)
    )
      invalid();
  } catch {
    invalid();
  }
  return result;
}
function day(value: unknown) {
  const result = text(value);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(result) ||
    !Number.isFinite(Date.parse(result)) ||
    new Date(result).toISOString().slice(0, 10) !== result
  )
    invalid();
  return result;
}
function timestamp(value: unknown) {
  const result = text(value);
  day(result.slice(0, 10));
  if (
    !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(result) ||
    !Number.isFinite(Date.parse(result))
  )
    invalid();
  return result;
}
function unique(values: string[]) {
  if (new Set(values).size !== values.length) invalid();
}
export function discoveryVersion(value: unknown) {
  const root = record(value);
  if (root.schema_version !== 1) invalid();
  if (!root.discovery)
    throw new ContentError(
      "当前内容服务尚未提供发现目录，请更新内容服务或更换服务地址。",
    );
  return digest(record(root.discovery).version);
}
export function parseDiscovery(value: unknown): DiscoveryCatalog {
  const root = record(value);
  if (root.schema_version !== 1) invalid();
  const updated_on = day(root.updated_on);
  const categories = items(root.categories).map((value) => {
    const row = record(value);
    const icon = text(row.icon);
    if (!["trophy", "graduation", "sparkles", "microscope"].includes(icon))
      invalid();
    return {
      id: identifier(row.id),
      title: short(row.title),
      icon: icon as DiscoveryCategory["icon"],
    };
  });
  if (
    !categories.length ||
    categories.length > 20 ||
    categories.some((c) => c.id === "community")
  )
    invalid();
  unique(categories.map((c) => c.id));
  const entries = items(root.entries).map((value) => {
    const row = record(value);
    const kind = text(row.kind);
    if (!Object.hasOwn(kindLabels, kind)) invalid();
    const refs = items(row.categories).map(identifier);
    unique(refs);
    if (!refs.length || refs.some((id) => !categories.some((c) => c.id === id)))
      invalid();
    const tags = items(row.tags).map((t) => short(t));
    if (tags.length > 8) invalid();
    const verified_on = day(row.verified_on);
    if (verified_on > updated_on) invalid();
    let schedule: DiscoverySchedule | null = null;
    if (row.schedule != null) {
      if (kind !== "competition") invalid();
      const s = record(row.schedule);
      schedule = {
        edition: short(s.edition),
        starts_at: timestamp(s.starts_at),
        ends_at: timestamp(s.ends_at),
        registration_deadline:
          s.registration_deadline == null
            ? null
            : timestamp(s.registration_deadline),
      };
      if (
        Date.parse(schedule.starts_at!) > Date.parse(schedule.ends_at!) ||
        (schedule.registration_deadline &&
          Date.parse(schedule.registration_deadline) >
            Date.parse(schedule.starts_at!))
      )
        invalid();
    }
    return {
      id: identifier(row.id),
      categories: refs,
      title: short(row.title),
      publisher: short(row.publisher),
      description: short(row.description, 500),
      kind: kind as ResourceKind,
      tags,
      url: externalUrl(row.url),
      source_url: externalUrl(row.source_url),
      verified_on,
      schedule,
    };
  });
  unique(entries.map((e) => e.id));
  if (entries.length > 1000) invalid();
  return { schema_version: 1, updated_on, categories, entries };
}
export function matchesResource(entry: DiscoveryResource, query: string) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const haystack = [
    entry.title,
    entry.publisher,
    entry.description,
    ...entry.tags,
  ]
    .join(" ")
    .toLocaleLowerCase();
  return words.every((word) => haystack.includes(word));
}
/** 服务返回的业务错误保留具体原因；网络异常转换为可操作的提示。 */
export function discoveryFailureMessage(error: unknown) {
  if (error instanceof ContentError) return error.message;
  if (error instanceof Error && error.name === "TimeoutError")
    return "读取发现内容超时，请检查网络后重试。";
  return "暂时无法读取发现内容，请确认内容服务和网络可用后重试。";
}

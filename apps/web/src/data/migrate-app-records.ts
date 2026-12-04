import { retireQuestionLibrary } from "./retire-question-library";
import {
  appRecordFormat,
  migrateNoteMetadata,
  type AppData,
} from "@solvemate/contracts";
import { noteFileMetadataPrefix, readNoteFile } from "./note-file-metadata";
import { recoverSkillChatDrafts } from "../state/conversation-drafts";

import ppt from "../../../../packages/contracts/ppt-generation.json";

type Saved = Record<string, unknown>;

function object(value: unknown): Saved {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Saved skill data is not an object.");
  return value as Saved;
}

function rename(value: unknown, fields: Record<string, string>) {
  const saved = object(value);
  return Object.fromEntries(
    Object.entries(saved).map(([key, item]) => {
      const next = Object.hasOwn(fields, key) ? fields[key] : key;
      if (next !== key && Object.hasOwn(saved, next))
        throw new Error("Saved skill data mixes old and new fields.");
      return [next, item];
    }),
  );
}

function research(value: unknown) {
  return rename(value, {
    skill: "instructions",
    toolId: "skillId",
    toolTitle: "skillTitle",
  });
}

export function migrateResearchOwner(value: unknown) {
  const saved = object(value);
  if (saved.research && object(saved.research).kind === "skill-authoring") {
    const next = { ...saved };
    delete next.research;
    return next;
  }
  return saved.research
    ? { ...saved, research: research(saved.research) }
    : saved;
}

function migrateCachedSkills(value: unknown): AppData {
  const saved = object(value);
  const next = {
    ...saved,
    conversations: (saved.conversations as unknown[]).map((item) => {
      const conversation = { ...migrateResearchOwner(item) };
      if (Array.isArray(conversation.messages))
        conversation.messages = conversation.messages.map(migrateResearchOwner);
      if (Array.isArray(conversation.turns))
        conversation.turns = conversation.turns.map(migrateResearchOwner);
      return conversation;
    }),
  } as unknown as AppData;
  if (saved.questionResearch && Number(saved.schemaVersion) < 6) {
    const { templates = [], ...workspace } = rename(saved.questionResearch, {
      tools: "skills",
      selectedToolId: "selectedSkillId",
    });
    const context = research(workspace.context);
    delete workspace.context;
    const template = object(context.template);
    const oldTemplates = templates as Saved[];
    const skills = Array.isArray(workspace.skills)
      ? workspace.skills.map((item) => rename(item, { skill: "instructions" }))
      : (oldTemplates.some((item) => item.id === template.id)
          ? oldTemplates
          : [...oldTemplates, template]
        ).map((item, index) => ({
          id: `legacy-${index}-${String(item.id).slice(0, 80)}`,
          title: item.title,
          description: "",
          instructions: context.instructions,
          template: item,
          source: "user",
          updatedAt: 0,
        }));
    const selectedSkillId = Array.isArray(workspace.skills)
      ? (workspace.selectedSkillId ?? null)
      : (skills.find((skill) => object(skill.template).id === template.id)
          ?.id ?? null);
    next.questionResearch = {
      ...workspace,
      skills: skills.some((skill) => skill.id === ppt.id)
        ? skills
        : [structuredClone(ppt), ...skills],
      selectedSkillId,
    } as unknown as NonNullable<AppData["questionResearch"]>;
  }
  return next;
}

function migrateImportedNoteSources(value: AppData): AppData {
  const library = value.noteLibrary;
  if (!Array.isArray(library?.notes)) return value;
  let changed = false;
  const notes = library.notes.map((note) => {
    if (
      !note ||
      note.sourceLabels !== undefined ||
      typeof note.content !== "string" ||
      !note.content.startsWith(noteFileMetadataPrefix + '{"sourceLabels":')
    )
      return note;
    const { content, metadata } = readNoteFile(note.content);
    if (!metadata?.sourceLabels.length || metadata.title !== undefined)
      return note;
    changed = true;
    return { ...note, content, sourceLabels: metadata.sourceLabels };
  });
  return changed ? { ...value, noteLibrary: { ...library, notes } } : value;
}

/** 已下线的预置技能不再恢复配置或草稿；已发送的问答快照保留。 */
function retireLectureSkill(data: AppData): AppData {
  const id = "lecture-development";
  let changed = false;
  const withoutBinding = <T extends { research?: { skillId?: string } | null }>(
    item: T,
  ): T => {
    if (item.research?.skillId !== id) return item;
    changed = true;
    const rest = { ...item };
    delete rest.research;
    return rest;
  };
  const workspace = data.questionResearch;
  const skills = workspace?.skills.filter((skill) => skill.id !== id);
  if (
    skills?.length !== workspace?.skills.length ||
    workspace?.selectedSkillId === id
  )
    changed = true;
  const skillDrafts = { ...data.skillDrafts };
  if (id in skillDrafts) {
    delete skillDrafts[id];
    changed = true;
  }
  const drafts = Object.fromEntries(
    Object.entries(data.drafts ?? {}).flatMap(([key, draft]) => {
      if (
        key === `skill:${id}:skill-authoring` ||
        key === `skill:${id}:skill-trial`
      ) {
        changed = true;
        return [];
      }
      const clean = withoutBinding(draft);
      const savedDrafts = clean.savedDrafts?.map(withoutBinding);
      return [[key, savedDrafts ? { ...clean, savedDrafts } : clean]];
    }),
  );
  const conversations = data.conversations.map(withoutBinding);
  if (!changed) return data;
  return {
    ...data,
    ...(workspace
      ? {
          questionResearch: {
            ...workspace,
            skills: skills!,
            selectedSkillId:
              workspace.selectedSkillId === id
                ? null
                : workspace.selectedSkillId,
          },
        }
      : {}),
    ...(data.skillDrafts ? { skillDrafts } : {}),
    ...(data.drafts ? { drafts } : {}),
    conversations,
  };
}

/** 仅用于读取旧缓存和未确认的保存。本机记录由本机服务升级。 */
export function migrateAppRecords(value: unknown): AppData {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Saved records are not an object.");
  const record = value as { schemaVersion?: number; drafts?: unknown };
  if (record.schemaVersion === appRecordFormat)
    return recoverSkillChatDrafts(
      retireLectureSkill(migrateImportedNoteSources(value as AppData)),
    );
  if (
    record.schemaVersion !== 3 &&
    record.schemaVersion !== 4 &&
    record.schemaVersion !== 5 &&
    record.schemaVersion !== 6 &&
    record.schemaVersion !== 7
  )
    throw new Error("Local data has an unsupported schema version.");
  value = retireQuestionLibrary(object(value));
  const next: AppData = {
    ...migrateCachedSkills(
      record.schemaVersion === 3 ? migrateNoteMetadata(value) : value,
    ),
    schemaVersion: appRecordFormat,
  };
  if (record.schemaVersion === 3 && record.drafts !== undefined) {
    if (
      !record.drafts ||
      typeof record.drafts !== "object" ||
      Array.isArray(record.drafts)
    )
      throw new Error("Saved drafts are not an object.");
    next.drafts = Object.fromEntries(
      Object.entries(record.drafts).map(([key, draft]) => [
        key,
        typeof draft === "string" ? { text: draft, references: [] } : draft,
      ]),
    );
  }
  return recoverSkillChatDrafts(
    retireLectureSkill(migrateImportedNoteSources(next)),
  );
}

import { describe, expect, it } from "vitest";
import { createInitialData } from "../data/catalog";
import { initializeTeachingSkills } from "./initialize";
import { changeResearch, removeSkill, researchWorkspace } from "./state";
import { skillFixture } from "./skills.test-support";
import question from "../../../../data/tools/question-development.json";

describe("teaching skill initialization", () => {
  it("preinstalls two official skills once and does not restore deleted skills", async () => {
    const data = await initializeTeachingSkills(createInitialData());
    expect(researchWorkspace(data).skills.map((t) => t.title)).toEqual([
      "PPT 生成",
      "试题研发",
      "试题精讲",
    ]);
    expect(researchWorkspace(data).selectedSkillId).toBeNull();
    expect(await initializeTeachingSkills(data)).toBe(data);
    const removed = researchWorkspace(data).skills.reduce(
      (d, t) => removeSkill(d, t.id),
      data,
    );
    expect(await initializeTeachingSkills(removed)).toBe(removed);
    expect(researchWorkspace(removed).skills).toEqual([]);
  });
  it("replaces unchanged legacy presets while preserving custom work and reading context", async () => {
    const source = createInitialData();
    const old = {
      ...skillFixture("legacy-0-template-choice"),
      title: question.template.title,
      instructions: question.skill,
      template: question.template,
      updatedAt: 0,
    };
    const data = changeResearch(source, {
      skills: [old, skillFixture()],
      selectedSkillId: old.id,
      source: { ...source.selection, pageNumber: 3 },
    });
    const result = await initializeTeachingSkills(data);
    expect(researchWorkspace(result).skills.map((t) => t.id)).toEqual([
      "question-development",
      "question-explanation",
      "example-skill",
    ]);
    expect(researchWorkspace(result).source).toEqual(
      researchWorkspace(data).source,
    );
    expect(result.conversations).toBe(data.conversations);
    expect(await initializeTeachingSkills(result)).toBe(result);
    const edited = changeResearch(source, {
      skills: [
        { ...old, template: { ...old.template, content: "用户修改的模板" } },
      ],
      selectedSkillId: old.id,
    });
    expect(await initializeTeachingSkills(edited)).toBe(edited);
  });
  it("uses the same version as the official publisher", async () => {
    const data = await initializeTeachingSkills(createInitialData());
    expect(
      researchWorkspace(data).skills.find((t) => t.id === question.id)?.version,
    ).toBe("bdc5430d8a4f201919c263712b2ae3f9542904aac00f91d8785b82fe335af2f5");
  });
});

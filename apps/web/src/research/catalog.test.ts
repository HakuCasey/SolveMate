import { expect, it } from "vitest";
import { createInitialData } from "../data/catalog";
import { skillFixture } from "./skills.test-support";
import { parseSkills, decodeSkill, officialSkillCatalog } from "./catalog";
import { installSkill, researchWorkspace } from "./state";

it("retains offline community skills without duplicating known releases or including custom skills", () => {
  const installed = {
    ...skillFixture(),
    source: "official" as const,
    version: "a".repeat(64),
  };
  const remote = {
    id: installed.id,
    title: installed.title,
    description: installed.description,
    latest_version: "b".repeat(64),
    updatedAt: 2,
  };
  const custom = skillFixture("custom-skill");
  expect(officialSkillCatalog([remote], [installed, custom])).toEqual([remote]);
  expect(officialSkillCatalog([], [installed, custom])).toEqual([
    {
      ...remote,
      latest_version: installed.version,
      updatedAt: installed.updatedAt,
    },
  ]);
});

it("checks downloaded identity and checksum before replacing an installed skill", async () => {
  const skill = { ...skillFixture(), source: "official" as const };
  const { instructions, ...fields } = skill;
  const bytes = new TextEncoder().encode(
    JSON.stringify({ ...fields, skill: instructions }),
  );
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  )
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const entry = {
    id: skill.id,
    title: skill.title,
    description: skill.description,
    latest_version: hash,
    updatedAt: 1,
  };
  const downloaded = await decodeSkill(bytes, entry);
  const data = installSkill(createInitialData(), downloaded);
  await expect(decodeSkill(new Uint8Array([1, 2, 3]), entry)).rejects.toThrow(
    "校验失败",
  );
  expect(researchWorkspace(data).skills).toEqual([downloaded]);
  await expect(decodeSkill(bytes, { ...entry, id: "other" })).rejects.toThrow(
    "目录不一致",
  );
  expect(() => parseSkills({ tools: [entry, entry] })).toThrow("重复编号");
});

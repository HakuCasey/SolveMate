import { describe, expect, it } from "vitest";
import { assertMetadata } from "@solvemate/contracts";
import { createInitialData } from "../data/catalog";
import { robotConfigurationBlob } from "./robot-transfer";

describe("robot configuration export", () => {
  it("exports all saved settings without external credentials or sessions", async () => {
    const robot = createInitialData().robots[0];
    robot.aiDefaults = {
      connectionId: "deepseek-local",
      modelId: "model",
      reasoningEffort: "high",
    };
    const original = structuredClone(robot);
    const blob = robotConfigurationBlob(robot);
    const text = await blob.text();
    const file = JSON.parse(text);
    expect(file).toEqual({
      format: "solvemate.robot",
      version: 1,
      robot: original,
    });
    assertMetadata("Robot", file.robot);
    expect(blob.type).toBe("application/json");
    expect(text).not.toContain("executablePath");
    expect(text).not.toContain("messages");
    expect(text).not.toContain("apiKey");
    expect(robot).toEqual(original);
  });
  it("captures saved settings before later edits", async () => {
    const robot = createInitialData().robots[0];
    const original = structuredClone(robot);
    const blob = robotConfigurationBlob(robot);
    robot.name = "更改后的名称";
    expect(JSON.parse(await blob.text()).robot).toEqual(original);
  });
});

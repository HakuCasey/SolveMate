import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRobot } from "../state/robots";
import { aiSettings } from "../ai/fixtures.test-support";
import { RobotAiPicker } from "./RobotAiPicker";

it("shows a deleted connection before sending without replacing the robot binding", () => {
  const robot = createRobot();
  robot.aiDefaults = { connectionId: "deepseek-local", modelId: "a" };
  const before = structuredClone(robot);
  const settings = aiSettings();
  settings.connections = settings.connections.filter(
    (c) => c.id !== "deepseek-local",
  );
  settings.deletedConnectionIds = ["deepseek-local"];
  const html = renderToStaticMarkup(
    createElement(RobotAiPicker, {
      robots: [robot],
      activeRobotId: robot.id,
      canUse: true,
      open: false,
      target: null,
      readOnlyReason: "",
      canApply: true,
      settings,
      onOpenChange: () => {},
      onTargetChange: () => {},
      onSave: async () => {},
    }),
  );
  expect(html).toContain("连接已删除");
  expect(html).toContain("重新选择服务和模型");
  expect(robot).toEqual(before);
});

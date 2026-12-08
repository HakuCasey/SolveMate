import { assertMetadata, type Robot } from "@solvemate/contracts";

const format = "solvemate.robot";
interface RobotConfigurationFile {
  format: typeof format;
  version: 1;
  robot: Robot;
}

/** 配置字段复用 Robot 校验；导出不包含连接路径、凭据或会话。 */
export function robotConfigurationBlob(robot: Robot) {
  assertMetadata("Robot", robot);
  const file: RobotConfigurationFile = {
    format,
    version: 1,
    robot: structuredClone(robot),
  };
  return new Blob([`${JSON.stringify(file, null, 2)}\n`], {
    type: "application/json",
  });
}

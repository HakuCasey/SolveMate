import { SidebarToggle } from "./SidebarLayout";
import styles from "./RobotsPage.module.css";

export type RobotWorkspaceSection = "robots" | "skills";

export function RobotWorkspaceSwitch({
  section,
  onChange,
}: {
  section: RobotWorkspaceSection;
  onChange: (section: RobotWorkspaceSection) => void;
}) {
  return (
    <>
      <SidebarToggle />
      <div
        className={styles.workspaceSwitch}
        role="group"
        aria-label="机器人页面"
      >
        <button
          type="button"
          aria-pressed={section === "robots"}
          onClick={() => onChange("robots")}
        >
          机器人
        </button>
        <button
          type="button"
          aria-pressed={section === "skills"}
          onClick={() => onChange("skills")}
        >
          技能
        </button>
      </div>
    </>
  );
}

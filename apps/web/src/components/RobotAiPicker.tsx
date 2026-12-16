import { resolveRobotAi } from "../ai/robot-config";
import { useRef } from "react";
import { Popover } from "radix-ui";
import {
  Bot,
  Brain,
  ChevronDown,
  GraduationCap,
  Settings,
  Sparkles,
} from "lucide-react";
import type { Robot, RobotAiDefaults } from "@solvemate/contracts";
import type { AiSettings } from "../ai/local-api";
import { PopoverPanel } from "./PopoverPanel";
import { AiSelectionForm } from "./AiSelectionForm";
import styles from "./RobotAiPicker.module.css";

export interface RobotAiTarget {
  robotId: string;
  action: "use" | "configure";
}

export function RobotAiPicker({
  robots,
  activeRobotId,
  unavailableName,
  canUse,
  open,
  target,
  readOnlyReason,
  canApply,
  settings,
  onOpenChange,
  onTargetChange,
  onSave,
}: {
  robots: Robot[];
  activeRobotId: string | null;
  unavailableName?: string | null;
  canUse: boolean;
  open: boolean;
  target: RobotAiTarget | null;
  readOnlyReason: string;
  canApply: boolean;
  settings: AiSettings | null;
  onOpenChange: (open: boolean) => void;
  onTargetChange: (target: RobotAiTarget | null) => void;
  onSave: (target: RobotAiTarget, config: RobotAiDefaults) => Promise<void>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const selected = robots.find((robot) => robot.id === activeRobotId);
  const editing = target && robots.find((robot) => robot.id === target.robotId);
  const ai = resolveRobotAi(selected, settings);
  const label = selected
    ? `${selected.name}${ai.deleted ? "（连接已删除）" : ""}`
    : unavailableName
      ? `${unavailableName}（已不可用）`
      : "选择机器人";

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger
        className={styles.trigger}
        aria-label="选择机器人"
        title={
          ai.deleted ? `${label}：请在机器人配置中重新选择服务和模型。` : label
        }
        disabled={!robots.length}
      >
        <Bot className={styles.triggerIcon} aria-hidden="true" />
        <span>{label}</span>
        <ChevronDown className={styles.chevron} aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <PopoverPanel
          ref={list}
          side="bottom"
          sideOffset={8}
          align="end"
          aria-label="机器人列表"
          width={164}
          padding={5}
          onInteractOutside={(event) => {
            const target = event.target;
            if (
              target instanceof Element &&
              (editor.current?.contains(target) ||
                target.closest("[data-settings-select]"))
            )
              event.preventDefault();
          }}
        >
          <Popover.Root
            open={!!editing}
            onOpenChange={(next) => {
              if (!next) onTargetChange(null);
            }}
          >
            <Popover.Anchor asChild>
              <div className={styles.rows}>
                {robots.map((robot) => {
                  const Icon =
                    robot.icon === "graduation-cap"
                      ? GraduationCap
                      : robot.icon === "sparkles"
                        ? Sparkles
                        : Bot;
                  return (
                    <div
                      className={styles.row}
                      key={robot.id}
                      data-selected={robot.id === activeRobotId}
                    >
                      <button
                        type="button"
                        className={styles.choose}
                        aria-pressed={robot.id === activeRobotId}
                        title={robot.name}
                        disabled={!canUse}
                        onClick={() =>
                          onTargetChange({ robotId: robot.id, action: "use" })
                        }
                      >
                        <Icon aria-hidden="true" />
                        <span>
                          {robot.name}
                          {resolveRobotAi(robot, settings).deleted
                            ? "（连接已删除）"
                            : ""}
                        </span>
                      </button>
                      <button
                        type="button"
                        className={styles.configure}
                        data-editing={editing?.id === robot.id}
                        aria-label={`配置${robot.name}的 AI`}
                        title="配置 AI"
                        onClick={() =>
                          onTargetChange({
                            robotId: robot.id,
                            action: "configure",
                          })
                        }
                      >
                        <span className={styles.aiIcon} aria-hidden="true">
                          <Brain />
                          <Settings className={styles.gear} />
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </Popover.Anchor>
            {editing && target && (
              <Popover.Portal>
                <PopoverPanel
                  ref={editor}
                  title={`${editing.name} · AI 选择`}
                  icon={Brain}
                  width={270}
                  padding={12}
                  side="left"
                  align="start"
                  closeLabel="关闭 AI 选择"
                  onInteractOutside={(event) => {
                    const target = event.target;
                    if (
                      target instanceof Element &&
                      (list.current?.contains(target) ||
                        target.closest("[data-settings-select]"))
                    )
                      event.preventDefault();
                  }}
                >
                  <AiSelectionForm
                    readOnlyReason={readOnlyReason}
                    key={`${editing.id}:${target.action}`}
                    scopeId={editing.id}
                    saved={editing.aiDefaults}
                    canApply={canApply}
                    settings={settings}
                    onSave={async (config) => {
                      await onSave(target, config);
                      onTargetChange(null);
                    }}
                  />
                </PopoverPanel>
              </Popover.Portal>
            )}
          </Popover.Root>
        </PopoverPanel>
      </Popover.Portal>
    </Popover.Root>
  );
}

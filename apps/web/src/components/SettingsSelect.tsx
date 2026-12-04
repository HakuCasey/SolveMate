import { useId } from "react";
import { Select } from "radix-ui";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import styles from "./SettingsSelect.module.css";

interface SettingsSelectProps {
  label: string;
  title?: string;
  className?: string;
  value: string;
  options: {
    value: string;
    name: string;
    group?: string;
    disabled?: boolean;
    emphasized?: boolean;
  }[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  compactValue?: string;
}

/** 使用页面主题绘制选项列表，避免系统原生菜单与应用外观不一致。 */
export function SettingsSelect({
  label,
  title,
  className = "",
  value,
  options,
  onValueChange,
  disabled = false,
  placeholder = "请选择",
  compactValue,
}: SettingsSelectProps) {
  const id = useId();
  // 服务可能用空字符串表示默认选项；Radix 将空值保留给未选择状态。
  const emptyOptionValue = `${id}:empty-option`;
  const hasEmptyOption = options.some((option) => option.value === "");
  const selectValue = (value: string) =>
    value === "" && hasEmptyOption ? emptyOptionValue : value;
  const groups = [...new Set(options.map((option) => option.group ?? ""))];

  function items(group: string) {
    return options
      .filter((option) => (option.group ?? "") === group)
      .map((option) => (
        <Select.Item
          key={option.value}
          value={selectValue(option.value)}
          disabled={option.disabled}
          className={styles.item}
          data-emphasized={option.emphasized || undefined}
        >
          <Select.ItemText>{option.name}</Select.ItemText>
          <Select.ItemIndicator className={styles.indicator}>
            <Check aria-hidden="true" />
          </Select.ItemIndicator>
        </Select.Item>
      ));
  }

  return (
    <div className={`${styles.field} ${className}`}>
      {compactValue === undefined && <label htmlFor={id}>{label}</label>}
      <Select.Root
        value={selectValue(value)}
        onValueChange={(next) =>
          onValueChange(next === emptyOptionValue ? "" : next)
        }
        disabled={disabled}
      >
        <Select.Trigger
          id={id}
          aria-label={label}
          title={title}
          className={styles.trigger}
          data-compact={compactValue !== undefined || undefined}
          data-emphasized={
            options.find((option) => option.value === value)?.emphasized ||
            undefined
          }
        >
          <Select.Value placeholder={placeholder}>{compactValue}</Select.Value>
          <Select.Icon className={styles.chevron}>
            <ChevronDown aria-hidden="true" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            className={styles.menu}
            data-settings-select=""
            position="popper"
            sideOffset={6}
            collisionPadding={12}
          >
            <Select.ScrollUpButton className={styles.scrollButton}>
              <ChevronUp aria-hidden="true" />
            </Select.ScrollUpButton>
            <Select.Viewport className={styles.viewport}>
              {groups.map((group) =>
                group ? (
                  <Select.Group key={`group:${group}`}>
                    <Select.Label className={styles.groupLabel}>
                      {group}
                    </Select.Label>
                    {items(group)}
                  </Select.Group>
                ) : (
                  <Select.Group key="ungrouped">{items(group)}</Select.Group>
                ),
              )}
            </Select.Viewport>
            <Select.ScrollDownButton className={styles.scrollButton}>
              <ChevronDown aria-hidden="true" />
            </Select.ScrollDownButton>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}

import { useEffect, useState } from "react";
import { Check, Circle, LoaderCircle } from "lucide-react";
import {
  readUpgradeProgress,
  type UpgradeProgress,
  type UpgradeStep,
} from "../storage/local-client";
import styles from "./UserDataUpgrade.module.css";

const steps = [
  ["checking", "检查用户数据版本"],
  ["backup", "备份旧数据"],
  ["converting", "转换并校验数据"],
  ["saving", "保存升级结果"],
] as const satisfies readonly [UpgradeStep, string][];

export function UserDataUpgradeSteps({
  progress,
}: {
  progress: UpgradeProgress;
}) {
  return (
    <ol className={styles.steps} aria-label="用户数据升级步骤">
      {steps.map(([id, label]) => {
        const done = progress.completed.includes(id);
        const current = id === progress.step;
        const Icon = done
          ? Check
          : current && progress.state === "running"
            ? LoaderCircle
            : Circle;
        return (
          <li
            key={id}
            data-current={current}
            aria-current={current ? "step" : undefined}
          >
            <Icon aria-hidden="true" />
            {label}
            {done && <span className={styles.result}>已完成</span>}
            {current && progress.state === "failed" && (
              <span className={styles.result}>失败</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function UserDataUpgradeHistory() {
  const [result, setResult] = useState<UpgradeProgress>();
  useEffect(() => {
    const abort = new AbortController();
    void readUpgradeProgress(abort.signal)
      .then((progress) => {
        if (!abort.signal.aborted && progress?.state === "completed")
          setResult(progress);
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, []);
  if (!result) return null;
  return (
    <details className={styles.history}>
      <summary>最近一次用户数据升级</summary>
      {result.finishedAt && (
        <time dateTime={new Date(result.finishedAt).toISOString()}>
          {new Date(result.finishedAt).toLocaleString()}
        </time>
      )}
      <UserDataUpgradeSteps progress={result} />
    </details>
  );
}

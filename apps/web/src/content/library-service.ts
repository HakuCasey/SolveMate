import type { ReadingSelection } from "@solvemate/contracts";
import type { InstalledCourse, InstallOptions } from "./storage";
import type { OfficialLibrary } from "./library";
import { materialApi } from "../materials/api";
import { DataRequestError } from "../refresh/errors";

interface Ports {
  read(): OfficialLibrary;
  refresh(): Promise<unknown>;
  load(): Promise<unknown>;
  install(
    courseId: string,
    update?: boolean,
    options?: InstallOptions,
  ): Promise<InstalledCourse | null>;
}

/** 修改规则不属于页面；保存失败保留条目状态，已经下载的包不回滚或删除。 */
export class OfficialLibraryService {
  private state = { busy: false, error: "" };
  private acquisition?: { id: string; settled: Promise<void> };
  private listeners = new Set<() => void>();
  constructor(private readonly ports: Ports) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(change: Partial<typeof this.state>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  private async run<T>(id: string, operation: () => Promise<T>): Promise<T> {
    if (this.acquisition) throw new Error("请等待当前资料操作完成。");
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => {
      finish = resolve;
    });
    // 保存文件、切换当前版本和重新读取资料共同构成一次下载或更新。
    this.acquisition = { id, settled };
    this.publish({ busy: true, error: "" });
    try {
      return await operation();
    } catch (error) {
      this.publish({
        error:
          error instanceof Error ? error.message : "资料操作失败，请重试。",
      });
      throw error;
    } finally {
      this.acquisition = undefined;
      this.publish({ busy: false });
      finish();
    }
  }
  acquire = (id: string, update = false) =>
    this.run(id, async () => {
      await this.ports.refresh();
      const before = this.ports.read().get(id);
      if (!update && before.metadata?.availability?.readerAvailable === true) {
        await materialApi.activate(
          before.metadata,
          before.metadata.currentVersion,
        );
        await this.ports.refresh();
        return true;
      }
      let target = before.packageState.saved;
      if (update || !target || target.available === false) {
        const desiredVersion =
          !update && target
            ? target.version
            : before.packageState.latestVersion;
        const cached = this.ports
          .read()
          .snapshot.installed.find(
            (item) =>
              item.courseId === before.source.id &&
              item.version === desiredVersion &&
              item.available !== false,
          );
        if (cached && (!update || before.packageState.checked)) target = cached;
        else {
          const repairVersion =
            !update && target?.available === false ? target.version : undefined;
          const installed = await this.ports.install(before.source.id, update, {
            materialId: id,
            ...(repairVersion ? { repairVersion } : {}),
          });
          await this.ports.load();
          target =
            installed ??
            this.ports
              .read()
              .snapshot.installed.find(
                (item) =>
                  item.courseId === before.source.id &&
                  item.version === desiredVersion &&
                  item.available !== false &&
                  (item.version !== before.version ||
                    !before.packageState.saved ||
                    before.packageState.saved.available === false),
              );
        }
      }
      if (!target) return false;
      const version = target.version;
      await this.ports.refresh();
      const current = this.ports.read().get(id);
      if (
        before.metadata &&
        current.metadata?.revision !== before.metadata.revision
      )
        throw new DataRequestError(
          "资料已变化，请刷新后重新选择。",
          "material_conflict",
          409,
        );
      if (!current.metadata)
        throw new Error("资料记录尚未建立，请重新读取后重试。");
      await materialApi.activate(current.metadata, version);
      await this.ports.refresh();
      return true;
    });
  read = async (
    id: string,
    previous?: ReadingSelection,
    requireDownload = false,
  ) => {
    // 只等待同一份资料的更新。失败也会结束等待，随后按实际状态打开保留的旧版。
    while (this.acquisition?.id === id) await this.acquisition.settled;
    await this.ports.refresh();
    const item = this.ports.read().get(id);
    if (requireDownload && !item.downloaded)
      throw new Error("资料已删除或本地文件不可用，请重新添加后再阅读。");
    return item.selection(previous);
  };
}

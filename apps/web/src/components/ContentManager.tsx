import {
  availableFilter,
  matchesFilter,
  type DiscoveryFilter,
} from "../discovery/filter";
import { DiscoveryFilters } from "../discovery/DiscoveryFilters";
import type { DiscoveryFavorites } from "../discovery/favorites";
import { DiscoveryToolbar } from "../discovery/DiscoveryToolbar";
import { ExternalLink, ArrowUpRight, Download, Settings } from "lucide-react";
import { DiscoveryCard } from "../discovery/DiscoveryCard";
import { officialSkillCatalog } from "../research/catalog";
import cardStyles from "../discovery/DiscoveryCard.module.css";
import { openSystemTarget } from "../settings/paths";
import type { PersonalMaterials } from "../materials/useMaterials";
import { OfficialSkills } from "../research/OfficialSkills";
import type { TeachingSkills } from "../research/useTeachingSkills";
import { useRef, useState } from "react";
import { AlertDialog } from "radix-ui";
import { RefreshCw, X } from "lucide-react";
import type { OfficialContent } from "../content/useOfficialContent";
import type { OfficialLibrary } from "../content/library";
import {
  contentApiBase,
  useContentServiceUrl,
  isPresetContentServiceUrl,
  normalizeContentServiceUrl,
  DEFAULT_CONTENT_SERVICE_URL,
  PUBLIC_CONTENT_SERVICE_URL,
} from "../content/settings";
import { OfficialContentActions } from "./OfficialContentActions";
import type { MaterialNavigation } from "../materials/MaterialActions";
import styles from "./ContentManager.module.css";
import { ContentServiceSettings } from "./ContentServiceSettings";

interface Props {
  contentServiceUrl?: string;
  onSaveContentService: (url: string | undefined) => Promise<unknown>;
  favorites: DiscoveryFavorites;
  query: string;
  onQuery: (query: string) => void;
  content: OfficialContent;
  skills: TeachingSkills;
  onUseSkill: () => void;
  library: OfficialLibrary;
  operation: { busy: boolean; error: string };
  onInstall: (id: string, update: boolean) => Promise<boolean>;
  onRead: (id: string) => Promise<void>;
  materials: PersonalMaterials;
  materialNavigation?: MaterialNavigation;
}
export function ContentManager({
  contentServiceUrl,
  onSaveContentService,
  favorites,
  query,
  onQuery,
  content,
  skills,
  onUseSkill,
  library,
  operation,
  onInstall,
  onRead,
  materials,
  materialNavigation,
}: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [filter, setFilter] = useState<DiscoveryFilter>({ kind: "all" });
  const matches = (text: string) =>
    text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const materialTags = (item: OfficialLibrary["entries"][number]) => [
    "资料",
    item.subjectTitle,
  ];
  const tags = [
    "全部",
    "资料",
    "技能",
    ...new Set(library.entries.flatMap((item) => materialTags(item).slice(1))),
  ];
  const activeFilter = availableFilter(filter, tags);
  const materialEntries = library.entries.filter(
    (item) =>
      matchesFilter(
        activeFilter,
        materialTags(item),
        favorites.has("material", item.id),
      ) &&
      matches(
        `${item.title} ${item.description} ${materialTags(item).join(" ")}`,
      ),
  );
  const skillEntries = officialSkillCatalog(skills.remote, skills.items).filter(
    (item) =>
      matchesFilter(activeFilter, ["技能"], favorites.has("skill", item.id)) &&
      matches(`${item.title} ${item.description} 技能`),
  );
  const { checking, connectionError, transfer, refresh, checkedAt } = content;
  const [activity, setActivity] = useState<
    "idle" | "checking" | "result" | "updating"
  >("idle");
  const checkButton = useRef<HTMLButtonElement>(null);
  const configuredServiceUrl = useContentServiceUrl();
  const serviceUrl = contentApiBase(configuredServiceUrl);
  const preset = isPresetContentServiceUrl(configuredServiceUrl);
  const [restoringAddress, setRestoringAddress] = useState(false);
  const [addressError, setAddressError] = useState("");
  const refreshSkills = skills.refresh;
  const skillUpdates = skills.remote.filter((release) =>
    skills.items.some(
      (tool) =>
        tool.source === "official" &&
        tool.id === release.id &&
        tool.version !== release.latest_version,
    ),
  );
  const materialUpdates = library.entries.filter(
    (item) => item.downloaded && item.packageState.updateAvailable,
  );
  const availableUpdates = skillUpdates.length + materialUpdates.length;
  const unknownVersions =
    skills.items.some(
      (t) =>
        t.source === "official" && !skills.remote.some((r) => r.id === t.id),
    ) ||
    library.entries.some(
      (item) => item.downloaded && item.packageState.unknown,
    );
  const unverifiedVersions = library.entries.some(
    (item) =>
      item.downloaded &&
      !item.packageState.current &&
      !item.packageState.updateAvailable &&
      !item.packageState.unknown,
  );
  const busy =
    !!transfer &&
    ["downloading", "verifying", "saving"].includes(transfer.phase);
  const checkError = connectionError || skills.connectionError;
  const result = checkError
    ? "未能检查全部社区内容，请重试。"
    : !checkedAt
      ? "未能完成检查，请重试。"
      : availableUpdates > 0
        ? `有 ${availableUpdates} 项内容可更新。`
        : unknownVersions
          ? "部分本地版本暂无法核对。"
          : unverifiedVersions
            ? "本地版本已变化，请重新检查。"
            : library.entries.some((item) => item.downloaded) ||
                skills.items.some((tool) => tool.source === "official")
              ? "已下载的社区内容均为最新版本。"
              : "暂无已下载的社区内容。";

  async function applyPublicAddress() {
    setRestoringAddress(true);
    setAddressError("");
    try {
      // 保存后由现有地址订阅触发重新读取，不能再调用闭包中的旧地址接口。
      await onSaveContentService(
        normalizeContentServiceUrl(DEFAULT_CONTENT_SERVICE_URL) ===
          PUBLIC_CONTENT_SERVICE_URL
          ? undefined
          : PUBLIC_CONTENT_SERVICE_URL,
      );
    } catch (error) {
      setAddressError(
        error instanceof Error ? error.message : "社区地址未保存，请重试。",
      );
    } finally {
      setRestoringAddress(false);
    }
  }

  async function updateAvailable() {
    setActivity("updating");
    try {
      for (const item of materialUpdates) {
        if (!(await onInstall(item.id, true))) return;
      }
      for (const tool of skillUpdates) await skills.download(tool);
    } catch {
      // 资料和技能各自显示操作错误，已保存的更新继续可用。
    } finally {
      setActivity("idle");
    }
  }

  return (
    <section className={styles.page} aria-label="社区内容">
      <DiscoveryToolbar title="社区内容" query={query} onQuery={onQuery}>
        <button
          onClick={() => {
            setLinkError("");
            void openSystemTarget(
              "https://hakucasey.github.io/SolveMate/",
            ).catch((error: unknown) =>
              setLinkError(
                error instanceof Error
                  ? error.message
                  : "无法打开官网，请重试。",
              ),
            );
          }}
        >
          <ExternalLink aria-hidden="true" />
          软件官网
        </button>
        <button
          ref={checkButton}
          type="button"
          disabled={
            activity !== "idle" ||
            checking ||
            skills.checking ||
            busy ||
            operation.busy ||
            !!skills.busy
          }
          onClick={async () => {
            setActivity("checking");
            await Promise.all([refresh(), refreshSkills()]);
            setActivity("result");
          }}
        >
          <RefreshCw aria-hidden="true" />
          {activity === "updating"
            ? "正在更新…"
            : checking || skills.checking || activity === "checking"
              ? "正在检查…"
              : "检查更新"}
        </button>
        <button
          type="button"
          aria-label="社区设置"
          title="社区设置"
          onClick={() => setSettingsOpen(true)}
        >
          <Settings aria-hidden="true" />
        </button>
      </DiscoveryToolbar>
      {settingsOpen && (
        <ContentServiceSettings
          contentServiceUrl={contentServiceUrl}
          onSave={onSaveContentService}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      <AlertDialog.Root
        open={activity === "result"}
        onOpenChange={(open) => {
          if (!open)
            setActivity((current) => (current === "result" ? "idle" : current));
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={styles.resultOverlay} />
          <AlertDialog.Content
            className={styles.resultDialog}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              checkButton.current?.focus();
            }}
          >
            <AlertDialog.Title>检查结果</AlertDialog.Title>
            <AlertDialog.Description>{result}</AlertDialog.Description>
            <div className={styles.resultActions}>
              <AlertDialog.Cancel>确定</AlertDialog.Cancel>
              {!checkError && checkedAt && availableUpdates > 0 && (
                <AlertDialog.Action onClick={() => void updateAvailable()}>
                  更新
                </AlertDialog.Action>
              )}
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
      <DiscoveryFilters
        label="社区标签筛选"
        tags={tags}
        selected={activeFilter}
        onSelect={setFilter}
        count={materialEntries.length + skillEntries.length}
      />
      <div className={styles.body}>
        {linkError && (
          <p role="alert" className={styles.notice}>
            {linkError}
          </p>
        )}
        {checkError && (
          <div className={styles.serviceNotice} role="alert">
            <p>
              {preset ? (
                <>当前网络无法访问 {serviceUrl}，请检查网络后重试。</>
              ) : (
                <>
                  当前地址 {serviceUrl}{" "}
                  无法获取社区内容，请点击右上角「社区设置」， 将服务地址改为{" "}
                  {PUBLIC_CONTENT_SERVICE_URL} 后重试。
                </>
              )}
            </p>
            <button
              type="button"
              disabled={checking || skills.checking || restoringAddress || busy}
              onClick={() => {
                if (preset) void Promise.all([refresh(), refreshSkills()]);
                else void applyPublicAddress();
              }}
            >
              {restoringAddress
                ? "正在保存…"
                : checking || skills.checking
                  ? "正在重试…"
                  : preset
                    ? "重试"
                    : "使用此地址并重试"}
            </button>
            {addressError && <p>{addressError}</p>}
          </div>
        )}
        {operation.error && (
          <p className={styles.notice} role="alert">
            {operation.error}
          </p>
        )}
        {skills.operationError && (
          <p className={styles.notice} role="alert">
            {skills.operationError}
          </p>
        )}
        {!materialEntries.length && !skillEntries.length && !checkError && (
          <p className={styles.empty}>
            {checking || skills.checking
              ? "正在读取社区目录…"
              : "没有找到相关内容"}
          </p>
        )}
        <div className={`${cardStyles.grid} ${styles.list}`}>
          {materialEntries.map((item) => {
            const { source: entry, packageState: state } = item;
            const saved = item.downloaded;
            const currentTransfer =
              transfer?.courseId === entry.id && transfer.materialId === item.id
                ? transfer
                : null;
            const pending =
              currentTransfer &&
              ["downloading", "verifying", "saving"].includes(
                currentTransfer.phase,
              );
            const { title } = item;
            return (
              <OfficialContentActions
                key={item.id}
                item={item}
                library={materials}
                directory={library.directory}
                navigation={materialNavigation}
              >
                <DiscoveryCard
                  title={title}
                  favorite={favorites.control("material", item.id)}
                  tags={materialTags(item)}
                  actions={
                    <>
                      {item.downloaded && (
                        <button
                          title="打开资料"
                          aria-label="打开资料"
                          onClick={() => void onRead(item.id)}
                        >
                          <ArrowUpRight aria-hidden="true" />
                        </button>
                      )}
                      {pending && currentTransfer.phase !== "saving" ? (
                        <button
                          title="取消下载"
                          aria-label="取消下载"
                          onClick={content.cancel}
                        >
                          <X aria-hidden="true" />
                        </button>
                      ) : !item.downloaded || state.updateAvailable ? (
                        <button
                          title={saved ? "更新资料" : "下载资料"}
                          aria-label={saved ? "更新资料" : "下载资料"}
                          disabled={
                            busy ||
                            checking ||
                            activity === "updating" ||
                            !item.canAcquire ||
                            operation.busy
                          }
                          onClick={() =>
                            void onInstall(item.id, item.downloaded).catch(
                              () => undefined,
                            )
                          }
                        >
                          {saved ? (
                            <RefreshCw aria-hidden="true" />
                          ) : (
                            <Download aria-hidden="true" />
                          )}
                        </button>
                      ) : null}
                    </>
                  }
                >
                  {state.unknown && (
                    <p className={styles.noticeInline}>
                      本地版本暂无法核对，仍可阅读。
                    </p>
                  )}
                  {currentTransfer && currentTransfer.phase !== "done" && (
                    <div
                      className={styles.transfer}
                      role={
                        currentTransfer.phase === "error" ? "alert" : "status"
                      }
                    >
                      {pending ? (
                        <>
                          <span>
                            {currentTransfer.phase === "saving"
                              ? "正在保存…"
                              : currentTransfer.phase === "verifying"
                                ? "正在校验…"
                                : currentTransfer.total
                                  ? `正在下载 ${Math.round((currentTransfer.received / currentTransfer.total) * 100)}%`
                                  : "正在获取版本…"}
                          </span>
                          <progress
                            aria-label={`${title}下载进度`}
                            max={currentTransfer.total || 1}
                            value={currentTransfer.received}
                          />
                        </>
                      ) : (
                        currentTransfer.message
                      )}
                    </div>
                  )}
                </DiscoveryCard>
              </OfficialContentActions>
            );
          })}
          {skillEntries.length > 0 && (
            <OfficialSkills
              favorites={favorites}
              entries={skillEntries}
              skills={skills}
              onUse={onUseSkill}
              updating={activity === "updating"}
            />
          )}
        </div>
      </div>
    </section>
  );
}

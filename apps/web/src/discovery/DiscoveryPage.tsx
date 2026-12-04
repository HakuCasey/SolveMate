import { availableFilter, matchesFilter, type DiscoveryFilter } from "./filter";
import { DiscoveryFilters } from "./DiscoveryFilters";
import { useEffect, useState, type ReactNode } from "react";
import {
  Compass,
  Trophy,
  GraduationCap,
  Sparkles,
  Microscope,
  RefreshCw,
  ExternalLink,
  Rss,
  Plus,
} from "lucide-react";
import { CommunityIcon } from "../components/CommunityIcon";
import { SidebarToggle } from "../components/SidebarLayout";
import { SettingsDialog } from "../components/SettingsDialog";
import { openSystemTarget } from "../settings/paths";
import { logError } from "../logger";
import { operations } from "../operations/store";
import { useDiscoveryFavorites, type DiscoveryFavorites } from "./favorites";
import { useDiscovery } from "./useDiscovery";
import { LocalEntryDialog, type EntryEdit } from "./LocalEntryDialog";
import { LocalEntryActions } from "./LocalEntryActions";
import {
  localCategories,
  resourceForLocal,
  useLocalDiscovery,
  type LocalCategory,
  type LocalEntry,
} from "./local-entries";
import { matchesResource } from "./catalog";
import { DiscoveryCard } from "./DiscoveryCard";
import cardStyles from "./DiscoveryCard.module.css";
import { DiscoveryToolbar } from "./DiscoveryToolbar";
import styles from "./DiscoveryPage.module.css";

function localTime(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).format(new Date(value));
}
export function DiscoveryPage({
  children,
  refreshMaterials,
  refreshSkills,
  communityChecking,
}: {
  refreshMaterials: () => Promise<void>;
  refreshSkills: () => Promise<void>;
  communityChecking: boolean;
  children: (search: {
    favorites: DiscoveryFavorites;
    query: string;
    onQuery: (query: string) => void;
  }) => ReactNode;
}) {
  const data = useDiscovery();
  const local = useLocalDiscovery();
  const favorites = useDiscoveryFavorites();
  const [edit, setEdit] = useState<EntryEdit | null>(null);
  const [searchReset, setSearchReset] = useState(0);
  useEffect(() => {
    void refreshMaterials();
    void refreshSkills();
  }, [refreshMaterials, refreshSkills]);
  const refreshing = data.loading || communityChecking;
  const refresh = () =>
    Promise.all([
      data.refresh(),
      favorites.refresh().catch(() => {}),
      refreshMaterials(),
      refreshSkills(),
      local.refresh().catch(() => {}),
    ]);
  const [selected, setSelected] = useState("community");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<DiscoveryFilter>({ kind: "all" });
  const [subscribing, setSubscribing] = useState(false);
  const [linkError, setLinkError] = useState("");
  // 固定产品分类在离线或远端尚无内容时仍可用于新建本地条目。
  const categories = Object.entries(localCategories).map(([id, title]) => ({
    id,
    title,
    icon: (
      {
        competitions: Trophy,
        courses: GraduationCap,
        "ai-tools": Sparkles,
        research: Microscope,
      } as const
    )[id as LocalCategory],
  }));
  const category = categories.find((c) => c.id === selected);
  const active = category?.id ?? "community";
  const entries = [
    ...(local.snapshot?.entries ?? [])
      .filter((e) => e.category === active)
      .map((e) => ({ ...resourceForLocal(e), local: e })),
    ...(data.catalog?.entries ?? [])
      .filter((e) => e.categories.includes(active))
      .map((e) => ({ ...e, local: undefined as LocalEntry | undefined })),
  ];
  function openEditor(original?: LocalEntry, copy = false) {
    if (!local.snapshot || !category) return;
    setEdit({
      id: original && !copy ? original.id : crypto.randomUUID(),
      storeId: local.snapshot.storeId,
      category: active as LocalCategory,
      ...(copy ? { copy: original } : { original }),
    });
  }
  const filters = ["全部", ...new Set(entries.flatMap((e) => e.tags))];
  const effectiveFilter = availableFilter(filter, filters);
  const visible = entries.filter(
    (e) =>
      matchesFilter(
        effectiveFilter,
        e.tags,
        favorites.has(e.local ? "local" : "discovery", e.id),
      ) && matchesResource(e, query),
  );
  async function open(url: string) {
    setLinkError("");
    try {
      await operations.run(
        { key: "discovery:open", label: "打开发现链接" },
        () => openSystemTarget(url),
      );
    } catch (error) {
      logError("Discovery link open failed.", error);
      setLinkError(
        error instanceof Error ? error.message : "无法打开链接，请重试。",
      );
    }
  }
  return (
    <section className={styles.page} aria-label="发现">
      <aside className={styles.categories}>
        <header className={styles.categoryHeading}>
          <SidebarToggle />
          <Compass aria-hidden="true" />
          <h1>发现</h1>
          <div className={styles.categoryActions}>
            <button
              title="订阅内容"
              aria-label="订阅内容"
              onClick={() => setSubscribing(true)}
            >
              <Rss aria-hidden="true" />
            </button>
            <button
              title="刷新发现内容"
              aria-label="刷新发现内容"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              <RefreshCw
                aria-hidden="true"
                className={refreshing ? styles.spinning : undefined}
              />
            </button>
          </div>
        </header>
        <nav aria-label="发现分类">
          {[
            { id: "community", title: "社区内容", icon: CommunityIcon },
            ...categories,
          ].map((c) => (
            <button
              key={c.id}
              type="button"
              aria-current={active === c.id ? "page" : undefined}
              onClick={() => {
                if (c.id === active) return;
                setSelected(c.id);

                setQuery("");
                setFilter({ kind: "all" });
                setLinkError("");
              }}
            >
              <c.icon aria-hidden="true" />
              {c.title}
            </button>
          ))}
        </nav>
      </aside>
      <div className={styles.content}>
        {favorites.error && (
          <p className={styles.notice} role="alert">
            {favorites.error}
            <button onClick={() => void favorites.refresh().catch(() => {})}>
              重新读取
            </button>
          </p>
        )}
        {active === "community" ? (
          <>
            {data.error && (
              <div className={styles.notice} role="alert">
                {data.error}{" "}
                <button
                  disabled={data.loading}
                  onClick={() => void data.refresh()}
                >
                  重试
                </button>
              </div>
            )}
            {children({ query, onQuery: setQuery, favorites })}
          </>
        ) : (
          <>
            <DiscoveryToolbar
              key={`${active}:${searchReset}`}
              title={category!.title}
              query={query}
              onQuery={setQuery}
            >
              <button
                aria-label="新建"
                title="新建"
                disabled={!local.snapshot}
                onClick={() => openEditor()}
              >
                <Plus aria-hidden="true" />
              </button>
            </DiscoveryToolbar>
            {local.error && (
              <p className={styles.notice} role="alert">
                {local.error}
                <button onClick={() => void local.refresh().catch(() => {})}>
                  重新读取
                </button>
              </p>
            )}
            <DiscoveryFilters
              key={active}
              label="内容筛选"
              tags={filters}
              selected={effectiveFilter}
              onSelect={setFilter}
              count={visible.length}
            />
            {data.error && (
              <div className={styles.notice} role="alert">
                {data.error} {data.catalog && "当前显示上次获取的内容。"}
                <button
                  disabled={data.loading}
                  onClick={() => void data.refresh()}
                >
                  重试
                </button>
              </div>
            )}
            {linkError && (
              <p className={styles.notice} role="alert">
                {linkError}
              </p>
            )}
            <div className={styles.scroll}>
              <div className={cardStyles.grid}>
                {visible.map((entry) => (
                  <DiscoveryCard
                    key={`${entry.local ? "local" : "remote"}:${entry.id}`}
                    title={entry.title}
                    favorite={favorites.control(
                      entry.local ? "local" : "discovery",
                      entry.id,
                    )}
                    subtitle={
                      entry.kind === "website"
                        ? undefined
                        : entry.publisher || "无"
                    }
                    description={
                      entry.kind === "competition" || entry.kind === "project"
                        ? undefined
                        : entry.description
                    }
                    fields={
                      entry.kind === "competition" || entry.kind === "project"
                        ? [
                            {
                              label: "报名截止",
                              value: entry.schedule?.registration_deadline
                                ? localTime(
                                    entry.schedule.registration_deadline,
                                  )
                                : "无",
                            },
                            {
                              label:
                                entry.kind === "project"
                                  ? "实施时间"
                                  : "比赛时间",
                              value: entry.schedule
                                ? [
                                    entry.schedule.starts_at
                                      ? localTime(entry.schedule.starts_at)
                                      : "无",
                                    entry.schedule.ends_at
                                      ? localTime(entry.schedule.ends_at)
                                      : "无",
                                  ].join(" 至 ")
                                : "无",
                            },
                          ]
                        : undefined
                    }
                    tags={entry.tags}
                    actions={
                      <>
                        {entry.local && local.snapshot && (
                          <LocalEntryActions
                            entry={entry.local}
                            storeId={local.snapshot.storeId}
                            onEdit={() => openEditor(entry.local)}
                            onCopy={() => openEditor(entry.local, true)}
                            onDelete={local.save}
                          />
                        )}
                        <a
                          href={entry.url}
                          title={
                            entry.kind === "skill"
                              ? "查看项目"
                              : entry.kind === "course"
                                ? "查看课程"
                                : "访问官网"
                          }
                          aria-label={
                            entry.kind === "skill"
                              ? "查看项目"
                              : entry.kind === "course"
                                ? "查看课程"
                                : "访问官网"
                          }
                          onClick={(event) => {
                            event.preventDefault();
                            void open(entry.url);
                          }}
                        >
                          <ExternalLink aria-hidden="true" />
                        </a>
                      </>
                    }
                  />
                ))}
              </div>
              {!visible.length && (
                <p className={styles.empty}>
                  {query || effectiveFilter.kind !== "all"
                    ? "没有找到匹配内容，试试其他关键词。"
                    : "此分类暂时没有内容。"}
                </p>
              )}
            </div>
            <div className={styles.updated} role="status">
              {data.loading
                ? "正在获取最新内容…"
                : `目录更新于 ${data.catalog?.updated_on ?? ""}`}
            </div>
          </>
        )}
      </div>
      {edit && (
        <LocalEntryDialog
          key={edit.id}
          edit={edit}
          onClose={() => setEdit(null)}
          onSave={async (fields) => {
            await local.save(
              edit.id,
              fields,
              edit.original?.revision ?? 0,
              edit.storeId,
            );
            setQuery("");
            setFilter({ kind: "all" });

            setSearchReset((v) => v + 1);
          }}
        />
      )}
      {subscribing && (
        <SettingsDialog
          title="订阅内容"
          icon={Rss}
          tabs={[]}
          active=""
          onSelect={() => {}}
          onClose={() => setSubscribing(false)}
        >
          <div className={styles.subscription}>
            <p>订阅功能暂未开放。</p>
            <button onClick={() => setSubscribing(false)}>好的</button>
          </div>
        </SettingsDialog>
      )}
    </section>
  );
}

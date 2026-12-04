import type { DiscoveryFavorites } from "../discovery/favorites";
import type { TeachingSkill } from "@solvemate/contracts";
import { TeachingSkillActions } from "./TeachingSkillActions";
import { skillTitle } from "./state";
import { SkillChoiceDialog } from "./SkillChoiceDialog";
import { useState } from "react";
import { ArrowUpRight, Download, RefreshCw } from "lucide-react";
import type { TeachingSkills } from "./useTeachingSkills";
import type { RemoteSkill } from "./catalog";
import { DiscoveryCard } from "../discovery/DiscoveryCard";
import styles from "../components/ContentManager.module.css";

export function OfficialSkills({
  favorites,
  entries,
  skills,
  onUse,
  updating,
}: {
  favorites: DiscoveryFavorites;
  entries: RemoteSkill[];
  skills: TeachingSkills;
  onUse: () => void;
  updating: boolean;
}) {
  const [choice, setChoice] = useState<TeachingSkill | null>(null);
  return (
    <>
      {choice && (
        <SkillChoiceDialog
          original={choice}
          skills={skills}
          onClose={() => setChoice(null)}
          onUsed={onUse}
        />
      )}
      {entries.map((entry) => {
        const installed = skills.items.find(
          (t) => t.id === entry.id && t.source === "official",
        );
        const title = installed ? skillTitle(installed) : entry.title;
        const remote = skills.remote.find((t) => t.id === entry.id);
        const update =
          !!installed &&
          !!remote &&
          installed.version !== remote.latest_version;
        const downloading = skills.busy === entry.id;
        return (
          <TeachingSkillActions
            key={entry.id}
            skills={skills}
            skill={installed}
          >
            <DiscoveryCard
              title={title}
              favorite={favorites.control("skill", entry.id)}
              tags={["技能"]}
              actions={
                <>
                  {installed && (
                    <button
                      title="查看技能"
                      aria-label="查看技能"
                      disabled={updating || !!skills.busy}
                      onClick={() => setChoice(structuredClone(installed))}
                    >
                      <ArrowUpRight aria-hidden="true" />
                    </button>
                  )}
                  {(!installed || update) && (
                    <button
                      title={
                        downloading
                          ? "正在下载…"
                          : installed
                            ? "更新技能"
                            : "下载技能"
                      }
                      aria-label={
                        downloading
                          ? "正在下载…"
                          : installed
                            ? "更新技能"
                            : "下载技能"
                      }
                      disabled={updating || !!skills.busy || !remote}
                      onClick={() => {
                        if (remote)
                          void skills.download(remote).catch(() => {});
                      }}
                    >
                      {update ? (
                        <RefreshCw aria-hidden="true" />
                      ) : (
                        <Download aria-hidden="true" />
                      )}
                    </button>
                  )}
                </>
              }
            >
              {downloading && (
                <p role="status" className={styles.transfer}>
                  正在下载…
                </p>
              )}
            </DiscoveryCard>
          </TeachingSkillActions>
        );
      })}
    </>
  );
}

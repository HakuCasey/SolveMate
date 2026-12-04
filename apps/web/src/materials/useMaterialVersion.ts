import { useEffect, useState } from "react";
import type { Material, MaterialLocation } from "@solvemate/contracts";
import { materialApi } from "./api";

export function useMaterialVersion(
  materials: Material[],
  location: MaterialLocation | null | undefined,
): { material?: Material; error?: string } {
  const id = location?.materialId;
  const version = location?.contentVersion;
  const current = materials.find((item) => item.id === id);
  const [historical, setHistorical] = useState<{
    id: string;
    version: string;
    material?: Material;
    error?: string;
  }>();
  const newerVersion = current?.currentVersion;
  const copiesRemoved = current?.availability?.copiesRemoved;
  useEffect(() => {
    if (
      !id ||
      !version ||
      !newerVersion ||
      newerVersion === version ||
      copiesRemoved
    )
      return;
    let active = true;
    void materialApi.version(id, version).then(
      (material) => {
        if (active) setHistorical({ id, version, material });
      },
      (error: unknown) => {
        if (active)
          setHistorical({
            id,
            version,
            error: error instanceof Error ? error.message : "版本读取失败。",
          });
      },
    );
    return () => {
      active = false;
    };
  }, [id, version, newerVersion, copiesRemoved]);
  if (copiesRemoved) return { error: "资料副本已删除。" };
  if (current && current.currentVersion === version)
    return { material: current };
  return historical && historical.id === id && historical.version === version
    ? historical
    : {};
}

import type {
  Material,
  MaterialLocation,
  ReadingReference,
} from "@solvemate/contracts";
export function makeMaterialReference(
  material: Pick<Material, "id" | "title" | "currentVersion">,
  location: MaterialLocation,
  text: string,
): ReadingReference {
  if (material.id !== location.materialId || !location.contentVersion)
    throw new Error("引用的资料版本不一致，请重新选择。");
  if (!text.trim()) throw new Error("没有选中文字，请重新选择。");
  if (text.length > 100000)
    throw new Error("引用内容过长，请选择较短的段落后提问。");
  return {
    title: `${material.title} · 第 ${location.pageNumber} 页`,
    selection: null,
    material: { ...location },
    quoteKind: "selection",
    content: text,
  };
}

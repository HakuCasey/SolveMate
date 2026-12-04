import type { LearningLocation, MaterialLocation } from "@solvemate/contracts";
/** 发布目录位置转换为固定版本的资料页。 */
export function materialLocation(
  selection: LearningLocation,
): MaterialLocation {
  if ("materialId" in selection) return selection;
  if (!selection.version || !selection.pageNumber)
    throw new Error("当前版本已不支持该引用方式");
  return {
    materialId: `${selection.courseId}:textbooks:${selection.itemId}`,
    contentVersion: selection.version,
    pageNumber: selection.pageNumber,
  };
}

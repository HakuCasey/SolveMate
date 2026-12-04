/** 连续阅读以视口内面积最大的页为当前页；边缘残留不改变提问关联。 */
export function primaryVisiblePage<
  T extends { visibleRect: { width: number; height: number } },
>(pages: readonly T[]): T | undefined {
  let selected: T | undefined;
  let largest = 0;
  for (const page of pages) {
    const area =
      Math.max(0, page.visibleRect.width) *
      Math.max(0, page.visibleRect.height);
    if (area > largest) {
      selected = page;
      largest = area;
    }
  }
  return selected;
}

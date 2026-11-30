export interface PageRange {
  start: number;
  end: number;
}

export function pageRanges(pages: number[]): PageRange[] {
  const sorted = [...new Set(pages)].sort((left, right) => left - right);
  const ranges: PageRange[] = [];
  for (const page of sorted) {
    const last = ranges.at(-1);
    if (last && page === last.end + 1) last.end = page;
    else ranges.push({ start: page, end: page });
  }
  return ranges;
}

export function pageRangeLabel({ start, end }: PageRange) {
  return start === end ? String(start) : `${start}–${end}`;
}

export function pageSelectionLabel(pages: number[]) {
  return `第 ${pageRanges(pages).map(pageRangeLabel).join("、")} 页`;
}

const MAX_SELECTED_PAGES = 200;

export function mergePageSelection(previous: number[], added: number[]) {
  const pages = [...new Set([...previous, ...added])];
  if (pages.length > MAX_SELECTED_PAGES)
    throw new Error(`最多选择 ${MAX_SELECTED_PAGES} 页。`);
  return pages.sort((left, right) => left - right);
}

export function addPageRange(
  pages: number[],
  start: number,
  end: number,
  pageCount: number,
) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 1 ||
    end < start ||
    end > pageCount
  )
    throw new Error(`页码应在 1 到 ${pageCount} 之间，结束页不能小于起始页。`);
  const length = end - start + 1;
  if (length > MAX_SELECTED_PAGES)
    throw new Error(`最多选择 ${MAX_SELECTED_PAGES} 页。`);
  const range = Array.from({ length }, (_, index) => start + index);
  return mergePageSelection(pages, range);
}

export function parsePageList(value: string, pageCount: number) {
  const text = value.trim();
  if (!text) throw new Error("请填写页码。");
  if (!/^\d+(?:\s*,\s*\d+)*$/.test(text))
    throw new Error("请使用英文逗号分隔页码，如 12,15,17。");
  const pages = mergePageSelection([], text.split(",").map(Number));
  if (pages.some((page) => page < 1 || page > pageCount))
    throw new Error(`页码应在 1 到 ${pageCount} 之间。`);
  return pages;
}

export function removePageRange(pages: number[], range: PageRange) {
  return pages.filter((page) => page < range.start || page > range.end);
}

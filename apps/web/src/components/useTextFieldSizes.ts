import { useState } from "react";

export const minimumTextFieldHeight = 120;
const dragRoom = 24;

type Sizes = {
  overrides: Partial<Record<string, number>>;
  preferred?: string;
};

export function textFieldHeights(
  ids: string[],
  available: number,
  sizes: Sizes,
) {
  const minimum = minimumTextFieldHeight;
  const budget = Math.max(minimum * ids.length, Math.floor(available));
  const maximum = budget - minimum * (ids.length - 1);
  const defaultHeight = Math.max(
    minimum,
    Math.floor((budget - dragRoom) / ids.length),
  );
  const heights = ids.map((id) =>
    Math.min(maximum, sizes.overrides[id] ?? defaultHeight),
  );
  let excess = heights.reduce((total, height) => total + height, 0) - budget;

  // 优先缩减自动分配的空间，最后缩减当前正在调整的输入框。
  const shrinkOrder = ids
    .map((id, index) => ({
      index,
      priority:
        id === sizes.preferred ? 2 : sizes.overrides[id] === undefined ? 0 : 1,
    }))
    .sort((left, right) => left.priority - right.priority);
  for (const { index } of shrinkOrder) {
    if (excess <= 0) break;
    const reduction = Math.min(excess, heights[index] - minimum);
    heights[index] -= reduction;
    excess -= reduction;
  }
  return { heights, maximum };
}

export function adjustedTextFieldSize(
  sizes: Sizes,
  id: string,
  height?: number,
): Sizes {
  if (height === undefined) {
    const overrides = { ...sizes.overrides };
    delete overrides[id];
    return {
      overrides,
      preferred: sizes.preferred === id ? undefined : sizes.preferred,
    };
  }
  return { overrides: { ...sizes.overrides, [id]: height }, preferred: id };
}

export function useTextFieldSizes() {
  const [sizes, setSizes] = useState<Sizes>({ overrides: {} });
  return {
    sizes,
    modified: Object.keys(sizes.overrides).length > 0,
    adjust: (id: string, height?: number) =>
      setSizes((previous) => adjustedTextFieldSize(previous, id, height)),
    reset: () => setSizes({ overrides: {} }),
  };
}

export type TextFieldSizes = ReturnType<typeof useTextFieldSizes>;

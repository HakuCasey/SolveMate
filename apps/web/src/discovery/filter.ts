/** 收藏、全部和标签属于同一组单选条件；搜索另行叠加。 */
export type DiscoveryFilter =
  { kind: "all" } | { kind: "favorites" } | { kind: "tag"; tag: string };

export function availableFilter(
  filter: DiscoveryFilter,
  tags: string[],
): DiscoveryFilter {
  return filter.kind === "tag" && !tags.includes(filter.tag)
    ? { kind: "all" }
    : filter;
}

export function matchesFilter(
  filter: DiscoveryFilter,
  tags: string[],
  favorite: boolean,
): boolean {
  switch (filter.kind) {
    case "all":
      return true;
    case "favorites":
      return favorite;
    case "tag":
      return tags.includes(filter.tag);
  }
}

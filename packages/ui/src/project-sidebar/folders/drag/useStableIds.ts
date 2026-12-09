import { useShallow } from "zustand/react/shallow";

/**
 * 让排序上下文的 items 保持引用稳定。
 *
 * 新的 items 数组会通过 SortableContext 穿透所有行的 memo；目录树每次渲染都重新投影，
 * 数组总是新的。浅比较相等时沿用上一次的结果，只有成员或顺序真的变化才发布。
 * 排序上下文要求可变数组，返回的数组不应被改动。
 */
export function useStableIds(ids: string[]): string[] {
  const select = useShallow((value: string[]) => value);
  return select(ids);
}

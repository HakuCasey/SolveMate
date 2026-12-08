export const minPdfZoom = 0.5;
export const maxPdfZoom = 3;

export function clampPdfZoom(value: number) {
  return Math.min(maxPdfZoom, Math.max(minPdfZoom, value));
}

/** 滚轮和触控板统一换算为像素增量，缩放限制与工具栏共用。 */
export function pdfWheelZoom(
  zoom: number,
  event: Pick<WheelEvent, "deltaY" | "deltaMode">,
  height: number,
) {
  const delta =
    event.deltaY *
    (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1);
  return clampPdfZoom(
    Math.round(zoom * Math.exp(-delta * 0.002) * 1000) / 1000,
  );
}

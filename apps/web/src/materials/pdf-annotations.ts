export type AnnotationColor = "red" | "green" | "yellow";
export type Point = { x: number; y: number };
export type AnnotationQuad = {
  upperLeft: Point;
  upperRight: Point;
  lowerLeft: Point;
  lowerRight: Point;
};
export type AnnotationPage = { pageNumber: number; quads: AnnotationQuad[] };
export type AnnotationContent = { pages: AnnotationPage[] } & (
  | { kind: "highlight"; color: AnnotationColor }
  | { kind: "underline" }
  | { kind: "comment"; text: string }
);
export type PdfAnnotation = AnnotationContent & {
  id: string;
  revision: number;
};
export type AnnotationList = { storeId: string; items: PdfAnnotation[] };
export type AnnotationTarget = { materialId: string; contentVersion: string };

export const annotationColors = {
  red: { label: "红色高亮", color: "#ed6b73" },
  green: { label: "绿色高亮", color: "#73c88b" },
  yellow: { label: "黄色高亮", color: "#edc94e" },
} satisfies Record<AnnotationColor, { label: string; color: string }>;

export function annotationLabel(annotation: AnnotationContent) {
  if (annotation.kind === "highlight")
    return annotationColors[annotation.color].label;
  return annotation.kind === "underline" ? "下划线" : "批注";
}

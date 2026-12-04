import type { Element, Root } from "hast";

const selector = "[data-formula-fit]";

function fitFormula(slot: HTMLElement) {
  const visual = slot.firstElementChild;
  if (!visual) return;

  const scale = Number(slot.style.getPropertyValue("--formula-scale")) || 1;
  const naturalWidth = Math.max(
    visual.getBoundingClientRect().width / scale,
    visual.scrollWidth,
  );
  // 隐藏的公式输入框不会占据版面，重开或渲染完成后由观察器重新测量。
  if (!naturalWidth) return;
  const width = `${Math.ceil(naturalWidth)}px`;
  if (slot.style.getPropertyValue("--formula-width") !== width)
    slot.style.setProperty("--formula-width", width);
  const available = slot.getBoundingClientRect().width;
  if (!available) return;
  const nextScale = Math.min(
    1,
    Math.floor((available / naturalWidth) * 10000) / 10000,
  );
  if (nextScale > 0 && Math.abs(nextScale - scale) >= 0.0001)
    slot.style.setProperty("--formula-scale", String(nextScale));
}

export function fitFormulas(content: ParentNode) {
  content.querySelectorAll<HTMLElement>(selector).forEach(fitFormula);
}

export function observeFormulas(content: HTMLElement) {
  const slots = [...content.querySelectorAll<HTMLElement>(selector)];
  if (content.matches(selector)) slots.unshift(content);
  if (!slots.length) return;
  const observer = new ResizeObserver((entries) => {
    const slots = new Set<HTMLElement>();
    for (const { target } of entries) {
      const slot = target.closest<HTMLElement>(selector);
      if (slot) slots.add(slot);
    }
    slots.forEach(fitFormula);
  });
  for (const slot of slots) {
    fitFormula(slot);
    observer.observe(slot);
    if (slot.firstElementChild) observer.observe(slot.firstElementChild);
  }
  return () => observer.disconnect();
}

/** 只给 KaTeX 的最外层节点加一层布局，保留原有 MathML 和 TeX。 */
export function wrapMarkdownFormulas() {
  function wrap(node: Root | Element) {
    node.children = node.children.map((child) => {
      if (child.type !== "element") return child;
      const classes = child.properties.className;
      const display =
        Array.isArray(classes) && classes.includes("katex-display");
      if (!display && !(Array.isArray(classes) && classes.includes("katex"))) {
        wrap(child);
        return child;
      }
      return {
        type: "element",
        tagName: "span",
        properties: { dataFormulaFit: display ? "display" : "inline" },
        children: [
          {
            type: "element",
            tagName: "span",
            properties: { dataFormulaVisual: "" },
            children: [child],
          },
        ],
      };
    });
  }
  return wrap;
}

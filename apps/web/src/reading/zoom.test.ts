import { describe, expect, it } from "vitest";
import { clampPdfZoom, pdfWheelZoom } from "./zoom";

describe("PDF wheel zoom", () => {
  it("uses the toolbar limits and normalizes wheel units", () => {
    expect(clampPdfZoom(0.1)).toBe(0.5);
    expect(clampPdfZoom(5)).toBe(3);
    expect(
      pdfWheelZoom(1, { deltaY: -100, deltaMode: 0 }, 800),
    ).toBeGreaterThan(1);
    expect(pdfWheelZoom(1, { deltaY: 100, deltaMode: 0 }, 800)).toBeLessThan(1);
    expect(pdfWheelZoom(1, { deltaY: 1, deltaMode: 1 }, 800)).toBe(
      pdfWheelZoom(1, { deltaY: 16, deltaMode: 0 }, 800),
    );
    expect(pdfWheelZoom(1, { deltaY: 1, deltaMode: 2 }, 800)).toBe(
      pdfWheelZoom(1, { deltaY: 800, deltaMode: 0 }, 800),
    );
    expect(pdfWheelZoom(3, { deltaY: -10000, deltaMode: 0 }, 800)).toBe(3);
    expect(pdfWheelZoom(0.5, { deltaY: 10000, deltaMode: 0 }, 800)).toBe(0.5);
  });
});

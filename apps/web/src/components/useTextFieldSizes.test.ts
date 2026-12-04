import { describe, expect, it } from "vitest";
import { adjustedTextFieldSize, textFieldHeights } from "./useTextFieldSizes";

describe("editor text field heights", () => {
  const fields = ["instructions", "template"];
  const automatic = { overrides: {} };

  it("leaves drag room and divides the rest equally by default", () => {
    expect(textFieldHeights(fields, 624, automatic)).toEqual({
      heights: [300, 300],
      maximum: 504,
    });
    expect(textFieldHeights(["instructions"], 624, automatic).heights).toEqual([
      600,
    ]);
  });

  it("keeps both fields usable when one reaches the maximum", () => {
    const adjusted = adjustedTextFieldSize(automatic, "template", 504);
    expect(textFieldHeights(fields, 624, adjusted).heights).toEqual([120, 504]);
    expect(textFieldHeights(fields, 330, adjusted).heights).toEqual([120, 210]);
    expect(textFieldHeights(fields, 200, adjusted)).toEqual({
      heights: [120, 120],
      maximum: 120,
    });
    expect(textFieldHeights(fields, 624, adjusted).heights).toEqual([120, 504]);
  });

  it("returns one field to automatic height without clearing the other setting", () => {
    const first = adjustedTextFieldSize(automatic, "instructions", 180);
    const both = adjustedTextFieldSize(first, "template", 220);
    const resetTemplate = adjustedTextFieldSize(both, "template");
    expect(textFieldHeights(fields, 624, resetTemplate).heights).toEqual([
      180, 300,
    ]);
  });
});

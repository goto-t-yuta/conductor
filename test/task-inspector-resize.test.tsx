import { describe, expect, it } from "vitest";
import { resizeInspectorDimension } from "../src/renderer/components/inspector/TaskInspectorFrame.js";

describe("Task inspector resizing", () => {
  it("changes the dimension by twice the outward drag distance", () => {
    expect(resizeInspectorDimension(600, 50, 1000, 520)).toBe(700);
    expect(resizeInspectorDimension(600, -30, 1000, 520)).toBe(540);
  });

  it("clamps the size to the available dimension and the minimum", () => {
    expect(resizeInspectorDimension(600, 500, 1000, 520)).toBe(1000);
    expect(resizeInspectorDimension(600, -500, 1000, 520)).toBe(520);
  });

  it("fits the available space if the window shrinks below the minimum mid-drag", () => {
    expect(resizeInspectorDimension(600, 50, 400, 520)).toBe(400);
    expect(resizeInspectorDimension(600, -50, 400, 520)).toBe(400);
  });
});

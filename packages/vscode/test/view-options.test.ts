/** The green-text option: what is in effect, not only what the user's settings say (usability review v0.25.0). */
import { describe, expect, it } from "vitest";
import { highlightState } from "../src/commands/view.js";

const GREEN = { "editorInlayHint.parameterForeground": "#2DA44E", "editorInlayHint.parameterBackground": "#2EA04326" };
const PURPLE = { "editorInlayHint.parameterForeground": "#8250DF" };

describe("whether proposed text is green", () => {
  it("is so where the user's colours are Stet's and nothing sets them over the user's", () => {
    expect(highlightState({ globalValue: GREEN }, "Dark+")).toEqual({ user: true, effective: true, overriddenBy: [] });
    expect(highlightState({}, "Dark+")).toEqual({ user: false, effective: false, overriddenBy: [] });
    expect(highlightState(undefined, "Dark+").effective).toBe(false);
  });

  it("isn't, and says why, where the workspace or a folder sets its own colour", () => {
    // The reported case: a workspace's purple, the user's green; "now green" and a tick.
    const ws = highlightState({ globalValue: GREEN, workspaceValue: PURPLE }, "Dark+");
    expect(ws).toEqual({ user: true, effective: false, overriddenBy: ["the workspace's settings"] });
    expect(highlightState({ workspaceFolderValue: PURPLE }, "Dark+").overriddenBy).toEqual(["the folder's settings"]);
    // The workspace setting Stet's own colours is no obstacle.
    expect(highlightState({ globalValue: GREEN, workspaceValue: GREEN }, "Dark+")).toMatchObject({ effective: true, overriddenBy: [] });
  });

  it("counts a block for the current theme, which beats the plain colours, and not another theme's", () => {
    const themed = { ...GREEN, "[Dark+]": PURPLE, "[Light+]": { "editorInlayHint.parameterForeground": "#000000" } };
    expect(highlightState({ globalValue: themed }, "Dark+")).toEqual({
      user: true,
      effective: false,
      overriddenBy: ["your user settings (for the theme Dark+)"],
    });
    expect(highlightState({ globalValue: { ...GREEN, "[Light+]": PURPLE } }, "Dark+").effective).toBe(true);
  });
});

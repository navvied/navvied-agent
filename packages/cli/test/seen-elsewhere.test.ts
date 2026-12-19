import { describe, expect, test } from "bun:test";
import { leaveOutPlaces } from "../src/seen-elsewhere.ts";

describe("what a window on another computer is not told", () => {
  test("no event of any kind keeps a full path of this computer under a path field", () => {
    const events = [
      { ev: "tool", id: "1", picture: { path: "/home/someone/shot.png", mime: "image/png" } },
      { ev: "caps", folders: [{ path: "/home/someone/project", name: "project" }] },
      { ev: "artifacts", items: [{ id: "a", path: "C:\\Users\\someone\\a.html" }] },
      { ev: "artifact", path: "/tmp/a.html" },
      { ev: "disk", disk: { path: "\\\\host\\share\\models", free: 1 } },
      { ev: "something-new", deep: [{ er: { path: "/srv/x" } }] },
    ];
    for (const event of events) {
      expect(leaveOutPlaces(event)).toBe(true);
      expect(JSON.stringify(event)).not.toMatch(/someone|\/tmp\/|share|\/srv\//);
    }
  });

  test("a path inside the project and what a tool was asked stay as they are", () => {
    const event = { ev: "tool", input: { path: "/home/someone/project/a.ts" }, change: { path: "src/a.ts" } };
    expect(leaveOutPlaces(event)).toBe(false);
    expect(event).toEqual({ ev: "tool", input: { path: "/home/someone/project/a.ts" }, change: { path: "src/a.ts" } });
  });
});

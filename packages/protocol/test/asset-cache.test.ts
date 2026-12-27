import { expect, test } from "bun:test";
import { ASSET_IMMUTABLE, ASSET_REVALIDATE, assetCaching } from "../src/index.ts";

test("a file whose name carries its content hash is kept for a year without asking again", () => {
  for (const path of ["/main-g5b5nsab.js", "/settings-dialog-9n010dmx.js", "/capabilities-layer-3gegkqen.js"]) expect(assetCaching(path)).toBe(ASSET_IMMUTABLE);
  expect(ASSET_IMMUTABLE).toBe("public, max-age=31536000, immutable");
});

test("every other file is asked for again, so a new build is seen at once", () => {
  for (const path of ["/", "/index.html", "/sw.js", "/main.js", "/boot.js", "/styles.css", "/manifest.webmanifest", "/icon-maskable-512.png", "/apple-touch-icon.png", "/main-g5b5nsab.js.map", "/x/main-g5b5nsab.js", "/main-G5B5NSAB.js", "/main-g5b5nsa.js"]) expect(assetCaching(path)).toBe(ASSET_REVALIDATE);
});

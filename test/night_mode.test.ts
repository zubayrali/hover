import { describe, expect, test } from "bun:test";

import { Config } from "../src/ui/settings/config.js";
import { shouldStartInNightMode } from "../src/ui/settings/night_mode.js";
import { normalizeWallpaperMeta } from "../src/ui/settings/wallpaper.js";

import type { WallpaperMeta } from "../src/ui/settings/config.js";

describe("night mode startup", () => {
  test("remembers the last mode by default", () => {
    expect(Config.SCHEMA.night_mode_startup.default).toBe("persist");
  });

  test("persist mode follows the last toggle", () => {
    expect(shouldStartInNightMode("persist", true)).toBe(true);
    expect(shouldStartInNightMode("persist", false)).toBe(false);
  });

  test("explicit light and dark startup modes still win", () => {
    expect(shouldStartInNightMode("night", false)).toBe(true);
    expect(shouldStartInNightMode("day", true)).toBe(false);
  });

  test("wallpaper stays visible in night mode unless hidden", () => {
    expect(Config.DEFAULTS.wallpaper_meta.hideInNight).toBe(false);
    expect(normalizeWallpaperMeta({ hideInNight: true }).hideInNight).toBe(
      true,
    );
  });

  test("legacy wallpaper metadata does not hide the wallpaper", () => {
    const legacy = {
      activeId: "preset_tiger",
      custom: [],
      presetThumbs: {},
      persistInNight: false,
    } as unknown as Partial<WallpaperMeta>;

    expect(normalizeWallpaperMeta(legacy).hideInNight).toBe(false);
  });
});

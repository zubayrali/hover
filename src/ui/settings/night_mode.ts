import type { NightModeStartup } from "./config.js";

export function shouldStartInNightMode(
  mode: NightModeStartup,
  lastMode: boolean,
): boolean {
  if (mode === "night") return true;
  if (mode === "persist") return lastMode;
  return false;
}

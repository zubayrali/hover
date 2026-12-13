import type { NewTabBehavior } from "../ui/settings/config.js";

export interface HomeRouteInput {
  search: string;
  isExtension: boolean;
  hasPending: boolean;
  hasIntendedUrl: boolean;
  newtabBehavior: NewTabBehavior;
}

/**
 * Decide whether `index.html` should mount the Home / Library page instead of
 * opening the document reader immediately.
 */
export function shouldOpenHomeView(input: HomeRouteInput): boolean {
  const params = new URLSearchParams(input.search);
  if (params.has("home")) return true;
  if (params.has("picker")) return true;
  if (input.hasPending || input.hasIntendedUrl) return false;
  if (!input.isExtension) return false;
  return input.newtabBehavior === "home";
}

import type { CSSProperties } from "react";

/** Deterministic muted hue (0-359) derived from a person or repository name. */
export function hueOf(name: string): number {
  let h = 0;
  for (const ch of name) {
    h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  }
  return h;
}

/** First visible grapheme uppercased for initial avatars. */
export function initialOf(name: string): string {
  return [...name.trim()][0]?.toUpperCase() ?? "?";
}

/** CSS variable binding consumed by `.of-avatar-tint` / `.of-avatar-square` so `.dark` updates reactively. */
export function avatarHueStyle(name: string, hue?: number): CSSProperties {
  return { "--avatar-hue": hue ?? hueOf(name) } as CSSProperties;
}

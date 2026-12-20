export type Lang = "zh" | "en";
export type Theme = "light" | "dark";
export type ShowcaseTab = "trails" | "specs" | "overview";
export type AgentTarget = "universal" | "codex";

export const REPO_URL = "https://github.com/iTgo-lyq/open-folio";
export const SITE_URL = "https://itgo-lyq.github.io/open-folio/";
export const APP_VERSION = __APP_VERSION__;

export const SHOWCASE_ORDER: readonly ShowcaseTab[] = [
  "trails",
  "specs",
  "overview",
];

export const AUTOPLAY_MS = 7000;

export function skillInstallCommand(
  skill: string,
  agent: AgentTarget,
): string {
  const agentFlag =
    agent === "codex"
      ? "--agent codex"
      : "--agent universal claude-code";
  const target = skill === "*" ? "'*'" : skill;
  return `npx skills add iTgo-lyq/open-folio --skill ${target} ${agentFlag} --copy -y`;
}

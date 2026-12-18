# Technical Implementation Preferences

This file maintains **concrete engineering and implementation preferences** only (abstract design philosophy lives in `SKILL.md`). Follow these preferences by default during design and coding; when the user corrects a reusable implementation preference after the fact, update this file directly.

## Configuration & Environment Variables

- **Expose ENV sparingly**: Expose environment variables only for deployment-specific external parameters (service URLs, ports, credentials/tokens, persistent data directories); avoid exposing ENV knobs for ordinary internal thresholds, temporary toggles, or minor internal behaviors.
- **Centralized parsing, fail-fast validation**: Parse and validate all ENV vars and config files in one centralized config module; fail explicitly at startup on missing or invalid values rather than scattering `process.env` reads across business logic.

## Edge Cases & Error Handling

- **Eliminate or fail honestly on extreme edge cases; avoid speculative fallbacks**: Prefer eliminating extreme edge cases via upstream design; when unavoidable, fail honestly with clear observability rather than adding silent workarounds. Add special adaptation or fallback logic only for mission-critical core business paths where failure carries a high cost.

## Testing & Mocking

- **Persist tests sparingly; keep routine logic checks temporary**: Commit only three categories of long-lived tests to the repository—regressions for real issues caught during acceptance or in production, cross-module core business flows, and high-business-value edge cases. Do not persist routine logic checks in the repo by default; write temporary checks in a workspace scratch directory during development for self-verification only.
- **Prefer system-level mocking over business-code hooks**: When mocking external dependencies or isolating environments, prefer system/external approaches such as proxies, network interception, or local stub servers; avoid adding test hooks or mock branches into business code unless strictly necessary.

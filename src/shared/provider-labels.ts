import type { AgentProvider } from "./types.js";

/**
 * Returns the canonical UI display name for an AgentProvider.
 */
export function formatAgentProviderLabel(provider: AgentProvider | string | null | undefined): string {
  switch (provider) {
    case "agy":
      return "AGY";
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    default:
      return provider ? String(provider) : "Codex";
  }
}

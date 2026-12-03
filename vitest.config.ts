import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Real git worktree / rebase tests can exceed 5s under parallel disk I/O contention on macOS
    testTimeout: 15_000,
    hookTimeout: 15_000,
    // Limit worker fan-out to avoid APFS / git subprocess contention spikes
    maxWorkers: 4,
    minWorkers: 1,
  },
});

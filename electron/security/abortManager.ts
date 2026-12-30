/**
 * Tracks active assistant runs and pending confirmation resolvers so the
 * visible Stop button can immediately abort network calls and tool waits.
 */
export class AbortManager {
  private activeRunId: string | null = null;
  private activeController: AbortController | null = null;
  private stopHooks = new Set<() => void>();

  startRun(runId: string): AbortSignal {
    this.stopActive();
    this.activeRunId = runId;
    this.activeController = new AbortController();
    return this.activeController.signal;
  }

  getActiveRunId(): string | null {
    return this.activeRunId;
  }

  getActiveSignal(): AbortSignal | null {
    return this.activeController?.signal ?? null;
  }

  registerStopHook(fn: () => void): () => void {
    this.stopHooks.add(fn);
    return () => {
      this.stopHooks.delete(fn);
    };
  }

  stopActive(): boolean {
    const hadActive = this.activeController !== null;
    if (this.activeController) {
      this.activeController.abort(new Error('Stopped by user'));
    }
    for (const hook of this.stopHooks) {
      try {
        hook();
      } catch {
        // Ignore hook errors during cancellation
      }
    }
    this.stopHooks.clear();
    this.activeController = null;
    this.activeRunId = null;
    return hadActive;
  }

  finishRun(runId: string): void {
    if (this.activeRunId === runId) {
      this.activeController = null;
      this.activeRunId = null;
      this.stopHooks.clear();
    }
  }
}

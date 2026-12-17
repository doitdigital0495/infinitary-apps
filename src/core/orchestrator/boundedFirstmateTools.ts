import type { BoundTool } from "../session/tools";

export const FIRSTMATE_TOOL_TIMEOUT_MS = 120_000;

export function boundedFirstmateTool(tool: BoundTool): BoundTool {
  return {
    ...tool,
    run: async (params, signal) => {
      const limit = new AbortController();
      const combined = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          tool.run(params, combined),
          new Promise<{ text: string }>((resolve) => {
            timer = setTimeout(() => {
              resolve({
                text: "The 2-minute time limit cut this tool call; its outcome may be unknown and it may still be running.",
              });
              limit.abort();
            }, FIRSTMATE_TOOL_TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

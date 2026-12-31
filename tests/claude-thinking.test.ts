import { beforeEach, describe, expect, it, vi } from "vitest";
import { FREE_TIER_DEFAULTS, type ModelChoice } from "@/lib/answers/registry";

const stream = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { stream };
  },
}));

import { claudeProvider, claudeThinking } from "@/lib/answers/claude";

const settings = (model: string): ModelChoice => ({ ...FREE_TIER_DEFAULTS.claude, model, role: "answer", registryId: null, source: "fallback" }) as ModelChoice;

describe("Claude thinking setting", () => {
  beforeEach(() => {
    stream.mockReset().mockImplementation(({ model }: { model: string }) => ({
      finalMessage: async () => ({
        model,
        stop_reason: "end_turn",
        content: [
          { type: "thinking", thinking: "", signature: "x" },
          { type: "text", text: "Yes.", citations: null },
        ],
        usage: { input_tokens: 1000, output_tokens: 300, output_tokens_details: { thinking_tokens: 200 } },
      }),
    }));
  });

  it("sends between_tools only to Sonnet 5.5", () => {
    expect(claudeThinking("claude-sonnet-5-5")).toEqual({ type: "between_tools" });
    expect(claudeThinking("claude-sonnet-5-6")).toBeUndefined();
    expect(claudeThinking("claude-sonnet-6")).toBeUndefined();
  });

  it("asks Sonnet 5.6 with no thinking setting, keeping the effort, and counts its thinking", async () => {
    const r = await claudeProvider.ask("q", { settings: settings("claude-sonnet-5-6") });
    const sent = stream.mock.calls[0][0];
    expect(sent).not.toHaveProperty("thinking");
    expect(sent.output_config).toEqual({ effort: "medium" });
    expect(r.answer).toBe("Yes.");
    expect(r.usage).toMatchObject({ outputTokens: 300, reasoningTokens: 200 });
    expect(r.cost.usd).toBeCloseTo(0.005);
    expect(r.cost.priceIds).toEqual(["claude-sonnet-5-6:input", "claude-sonnet-5-6:output"]);
  });

  it("still turns thinking off on Sonnet 5.5", async () => {
    await claudeProvider.ask("q", { settings: settings("claude-sonnet-5-5") });
    expect(stream.mock.calls[0][0].thinking).toEqual({ type: "between_tools" });
  });
});

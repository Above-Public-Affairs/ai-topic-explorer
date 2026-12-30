import { beforeEach, describe, expect, it, vi } from "vitest";
import { FREE_TIER_DEFAULTS } from "@/lib/answers";
import { claudeProvider, claudeThinking } from "@/lib/answers/claude";

const { stream } = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { stream };
  },
}));

describe("claudeThinking", () => {
  it("turns thinking off only on Sonnet 5.5, the one model that accepts between_tools", () => {
    expect(claudeThinking("claude-sonnet-5-5")).toEqual({ type: "between_tools" });
  });

  it.each(["claude-sonnet-5-6", "claude-sonnet-5", "claude-haiku-5-5", "claude-sonnet-6"])("asks %s with adaptive thinking", (model) => {
    expect(claudeThinking(model)).toEqual({ type: "adaptive" });
  });
});

describe("asking Sonnet 5.6", () => {
  const settings = { ...FREE_TIER_DEFAULTS.claude, model: "claude-sonnet-5-6", registryId: null, source: "registry" as const };
  const usage = (thinking: number, searches: number) => ({
    input_tokens: 100,
    output_tokens: 50,
    output_tokens_details: { thinking_tokens: thinking },
    server_tool_use: { web_search_requests: searches },
  });
  const reply = (r: object) => ({ finalMessage: async () => ({ model: "claude-sonnet-5-6", ...r }) });
  beforeEach(() => stream.mockReset());

  it("resumes a paused turn without its thinking blocks, with fewer searches left, and totals the thinking tokens", async () => {
    const search = { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q" } };
    stream
      .mockReturnValueOnce(reply({ stop_reason: "pause_turn", content: [{ type: "thinking", thinking: "", signature: "x" }, search], usage: usage(20, 2) }))
      .mockReturnValueOnce(reply({ stop_reason: "end_turn", content: [{ type: "text", text: "Yes." }], usage: usage(5, 0) }));

    const r = await claudeProvider.ask("Question?", { settings });

    const [first, second] = stream.mock.calls.map((c) => c[0]);
    expect(first.thinking).toEqual({ type: "adaptive" });
    expect(second.tools[0].max_uses).toBe(first.tools[0].max_uses - 2);
    expect(second.messages[1]).toEqual({ role: "assistant", content: [search] });
    expect(r.answer).toBe("Yes.");
    expect(r.usage.reasoningTokens).toBe(25);
  });
});

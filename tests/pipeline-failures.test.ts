import { describe, expect, it } from "vitest";
import { summarizeFailures } from "@/lib/pipeline/failures";
import type { RunPipelineResult } from "@/lib/pipeline/run";
import { weeklyReports, type ItemOutcome } from "@/lib/worker/weekly";

type Answer = RunPipelineResult["answers"][number];
const ok = (provider: Answer["provider"], extraction: Answer["extraction"] = { extractionId: "x", ok: true, costUsd: 0 }): Answer => ({
  answerId: "a",
  provider,
  question: "q",
  ok: true,
  answerCostUsd: 0.01,
  extraction,
});
const failed = (provider: Answer["provider"], errorKind: Answer["errorKind"], error: string): Answer => ({
  answerId: "a",
  provider,
  question: "q",
  ok: false,
  answerCostUsd: 0,
  error,
  errorKind,
});

describe("summarizeFailures", () => {
  it("is empty when nothing failed", () => {
    const s = summarizeFailures([ok("claude"), ok("grok")]);
    expect(s).toEqual({ providers: [], extractionFailed: 0, headline: "" });
  });

  it("names the AI, the count and the error kind (the Nov 21 Grok case)", () => {
    const answers = [
      ...Array.from({ length: 8 }, () => ok("grok")),
      ...Array.from({ length: 24 }, () => failed("grok", "rate_limited", "rate_limited: 429 Your team has used all available credits")),
      ...Array.from({ length: 32 }, () => ok("claude")),
    ];
    const s = summarizeFailures(answers);
    expect(s.headline).toBe("Grok 24 of 32 calls failed (rate_limited)");
    expect(s.providers).toEqual([
      { provider: "grok", failed: 24, of: 32, kinds: { rate_limited: 24 }, sample: "rate_limited: 429 Your team has used all available credits" },
    ]);
  });

  it("lists the worst AI first, kinds by frequency, and counts failed extractions", () => {
    const s = summarizeFailures([
      failed("openai", "quota_exhausted", "quota_exhausted: 429 You have no credits remaining."),
      failed("openai", "quota_exhausted", "quota_exhausted: 429 You have no credits remaining."),
      failed("openai", "timeout", "timeout: aborted"),
      failed("gemini", undefined, "answer not stored: connection reset"),
      ok("claude", { extractionId: "", ok: false, costUsd: 0, error: "Extraction returned incomplete JSON" }),
    ]);
    expect(s.headline).toBe("ChatGPT 3 of 3 calls failed (quota_exhausted, timeout); Gemini 1 of 1 calls failed (not_stored); 1 extraction failed");
    expect(s.extractionSample).toBe("Extraction returned incomplete JSON");
  });

  it("keeps different causes apart once the Error Reporter folds the counts", () => {
    // The Error Reporter replaces numbers with <n>; what's left must differ by AI and kind.
    const fold = (m: string) => m.replace(/\b\d+\b/g, "<n>");
    const grok = summarizeFailures([failed("grok", "quota_exhausted", "x")]).headline;
    const openai = summarizeFailures([failed("openai", "quota_exhausted", "x"), ok("openai")]).headline;
    const grokRate = summarizeFailures([failed("grok", "rate_limited", "x"), ok("grok"), ok("grok")]).headline;
    expect(new Set([fold(grok), fold(openai), fold(grokRate)]).size).toBe(3);
  });
});

describe("weeklyReports", () => {
  const ran = (name: string, answers: Answer[], extra: Partial<ItemOutcome> = {}): ItemOutcome => {
    const failures = summarizeFailures(answers);
    return {
      watchItemId: `id-${name}`,
      name,
      outcome: "ran",
      runId: `run-${name}`,
      status: failures.headline ? "partial" : "complete",
      ...(failures.headline ? { failures } : {}),
      ...extra,
    };
  };
  const grokOut = () => [ok("claude"), failed("grok", "quota_exhausted", "quota_exhausted: grok: out of credits (HTTP 402)"), failed("grok", "quota_exhausted", "x")];

  it("files an AI out of credits as one report for every snapshot (the Nov 29 Grok case)", () => {
    const reports = weeklyReports([ran("Data centers", grokOut()), ran("Oil and gas", grokOut()), ran("Renewables", grokOut())]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      level: "warning",
      message: "Weekly snapshots missing Grok: Quota exhausted — check the provider's billing",
      context: { provider: "grok", kind: "quota_exhausted", snapshots: "3 of 3", sample: "quota_exhausted: grok: out of credits (HTTP 402)" },
    });
    expect((reports[0].context.items as unknown[]).length).toBe(3);
  });

  it("words the outage the same whatever the counts, so repeats group", () => {
    const a = weeklyReports([ran("A", grokOut())])[0].message;
    const b = weeklyReports([ran("B", [...grokOut(), failed("grok", "quota_exhausted", "y")])])[0].message;
    expect(a).toBe(b);
  });

  it("still reports a snapshot for anything besides the outage", () => {
    const items = [
      ran("Data centers", [...grokOut(), failed("gemini", "timeout", "t")]),
      ran("Renewables", grokOut(), { stoppedAtCapUsd: 6 }),
      ran("Oil and gas", [ok("claude"), ok("grok")]),
    ];
    const messages = weeklyReports(items).map((r) => r.message);
    expect(messages).toEqual([
      "Weekly snapshots missing Grok: Quota exhausted — check the provider's billing",
      "Weekly snapshot for Data centers finished partial: Gemini 1 of 1 calls failed (timeout) (Grok reported separately)",
      "Weekly snapshot for Renewables finished partial (stopped at $6 cap) (Grok reported separately)",
    ]);
  });

  it("reports other failures per snapshot, as before", () => {
    const reports = weeklyReports([ran("A", [ok("claude"), failed("openai", "timeout", "t")])]);
    expect(reports.map((r) => r.message)).toEqual(["Weekly snapshot for A finished partial: ChatGPT 1 of 1 calls failed (timeout)"]);
  });

  it("reports a failed snapshot as an error", () => {
    const reports = weeklyReports([{ watchItemId: "i", name: "A", outcome: "failed", reason: "boom" }]);
    expect(reports).toEqual([expect.objectContaining({ level: "error", message: "Weekly snapshot failed for A: boom" })]);
  });
});

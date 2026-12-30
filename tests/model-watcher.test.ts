import { describe, expect, it, vi } from "vitest";
import { Prisma, type PrismaClient } from "@/app/generated/prisma/client";
import type { ProviderId } from "@/lib/answers";
import { dayStart, runModelWatcher, type RegistryRecord } from "@/lib/watchers/models";
import { decide, isFlagship, isOlderVersion, modelVersion, isOfficialUrl, parseReport, quoteOnPage, type CheckOutput, type DefaultReport } from "@/lib/watchers/models-check";

const report = (over: Partial<DefaultReport> = {}): DefaultReport => ({
  sameAsCurrent: false,
  consumerName: "Sonnet 6",
  apiModelId: "claude-sonnet-6",
  mappingIsGuess: false,
  evidenceUrl: "https://claude.com/pricing",
  evidenceQuote: "Free plan includes Sonnet 6",
  effectiveDate: "2026-11-09",
  notes: "",
  ...over,
});
const current = { model: "claude-sonnet-5-5", sourceUrl: "https://claude.com/pricing" };
const page = "<html><body><h2>Free</h2><p>Free plan includes&nbsp;<b>Sonnet 6</b> and Haiku.</p></body></html>";
const deps = { fetchPage: async () => page, modelExists: async () => true, hasPrices: () => true };

describe("evidence rules", () => {
  it("accepts only the provider's own domains", () => {
    expect(isOfficialUrl("claude", "https://support.claude.com/en/articles/1")).toBe(true);
    expect(isOfficialUrl("openai", "https://help.openai.com/en/articles/6825453")).toBe(true);
    expect(isOfficialUrl("gemini", "https://support.google.com/gemini/answer/1")).toBe(true);
    expect(isOfficialUrl("claude", "https://claude.com.evil.example/pricing")).toBe(false);
    expect(isOfficialUrl("openai", "https://www.theverge.com/openai")).toBe(false);
    expect(isOfficialUrl("gemini", "https://google.com/search?q=gemini")).toBe(false);
    expect(isOfficialUrl("grok", "not a url")).toBe(false);
  });

  it("refuses flagship tiers", () => {
    expect(isFlagship("claude", "claude-opus-5-5")).toBe(true);
    expect(isFlagship("claude", "claude-fable-5-2")).toBe(true);
    expect(isFlagship("gemini", "gemini-3.5-pro")).toBe(true);
    expect(isFlagship("openai", "gpt-6-pro")).toBe(true);
    expect(isFlagship("grok", "grok-4.7")).toBe(true);
    expect(isFlagship("claude", "claude-sonnet-6")).toBe(false);
    expect(isFlagship("gemini", "gemini-3.5-flash-lite")).toBe(false);
  });

  it("spots a downgrade, the mark of a stale page", () => {
    expect(modelVersion("claude-sonnet-5-5")).toEqual([5, 5]);
    expect(modelVersion("gemini-3.5-flash-lite")).toEqual([3, 5]);
    expect(modelVersion("claude-haiku-4-5-20251001")).toEqual([4, 5]);
    // Both false positives from the first real check (Nov 10, 2026).
    expect(isOlderVersion("claude-sonnet-5", "claude-sonnet-5-5")).toBe(true);
    expect(isOlderVersion("gpt-5.6-luna", "gpt-6-luna")).toBe(true);
    expect(isOlderVersion("claude-sonnet-6", "claude-sonnet-5-5")).toBe(false);
    expect(isOlderVersion("gemini-3.5-flash", "gemini-3.5-flash-lite")).toBe(false); // a family move, same version
    expect(isOlderVersion("grok-5", "grok-4.3")).toBe(false);
  });

  it("matches a quote whatever the markup and spacing", () => {
    expect(quoteOnPage("Free plan includes Sonnet 6", page)).toBe(true);
    expect(quoteOnPage("Free plan includes Opus 6", page)).toBe(false);
    expect(quoteOnPage("Free", page)).toBe(false); // too short to mean anything
  });

  it("reads a malformed report as no change", () => {
    expect(parseReport(null).sameAsCurrent).toBe(true);
    expect(parseReport({ sameAsCurrent: "no" }).sameAsCurrent).toBe(true);
    expect(parseReport({ effectiveDate: "soon" }).effectiveDate).toBe("");
  });
});

describe("decide", () => {
  it("is unchanged when the report says so or names the current model", async () => {
    expect((await decide("claude", current, report({ sameAsCurrent: true }), deps)).verdict).toBe("unchanged");
    expect((await decide("claude", current, report({ apiModelId: "claude-sonnet-5-5" }), deps)).verdict).toBe("unchanged");
  });

  it("reports a change with an official page, a quote on it and a served model", async () => {
    const d = await decide("claude", current, report(), deps);
    expect(d).toMatchObject({ verdict: "changed", modelId: "claude-sonnet-6", isGuess: false, sourceUrl: "https://claude.com/pricing", effectiveDate: "2026-11-09" });
  });

  it("knows which models prices.ts can price", async () => {
    const { hasPrices } = await import("@/lib/watchers/models-check");
    expect(hasPrices("claude", "claude-sonnet-5-5")).toBe(true);
    expect(hasPrices("claude", "claude-sonnet-5-6")).toBe(true);
    expect(hasPrices("gemini", "gemini-3.6-flash")).toBe(true);
  });

  it("keeps the guess flag when the API id is a best match", async () => {
    expect(await decide("claude", current, report({ mappingIsGuess: true }), deps)).toMatchObject({ verdict: "changed", isGuess: true });
  });

  it("holds back without clear evidence", async () => {
    const cases: [Partial<DefaultReport>, typeof deps | undefined, RegExp][] = [
      [{ evidenceUrl: "https://news.example.com/claude" }, undefined, /no official page/],
      [{ evidenceQuote: "" }, undefined, /quoted nothing/],
      [{ apiModelId: "claude-opus-6" }, undefined, /flagship/],
      [{ apiModelId: "claude-sonnet-5" }, undefined, /older version/],
      [{ evidenceQuote: "Free plan includes Sonnet 7 now" }, undefined, /isn't on/],
      [{}, { ...deps, fetchPage: async () => Promise.reject(new Error("HTTP 403")) }, /couldn't be fetched/],
      [{}, { ...deps, modelExists: async () => false }, /doesn't serve/],
      [{}, { ...deps, hasPrices: () => false }, /no price/],
    ];
    for (const [over, d, reason] of cases) {
      const r = await decide("claude", current, report(over), d ?? deps);
      expect(r.verdict, JSON.stringify(over)).toBe("unclear");
      expect(r.verdict === "unclear" && r.reason).toMatch(reason);
    }
  });
});

describe("declined switches", () => {
  const hydrogen = report({
    consumerName: "Gemini 4 Hydrogen",
    apiModelId: "gemini-4-hydrogen",
    evidenceUrl: "https://support.google.com/gemini/answer/18648722?hl=en&co=GENIE.Platform%3DAndroid",
    evidenceQuote: "When you use Auto, Gemini will select Hydrogen or a fast, lightweight model",
  });
  const flashLite = { model: "gemini-3.5-flash-lite", sourceUrl: "https://gemini.google/release-notes/" };
  // Would pass every other check, so only the declined rule can hold it back.
  const passes = { fetchPage: async () => `<p>${hydrogen.evidenceQuote}</p>`, modelExists: async () => true, hasPrices: () => true };

  it("holds back Hydrogen cited from the help page Josh turned down (Nov 21, 2026)", async () => {
    const d = await decide("gemini", flashLite, hydrogen, { ...passes, now: new Date("2026-11-22T13:00:00Z") });
    expect(d).toMatchObject({ verdict: "unchanged", sourceUrl: flashLite.sourceUrl });
    expect(d.verdict === "unchanged" && d.declined).toMatch(/gemini-4-hydrogen .* turned down 2026-11-21 until 2026-12-19/);
  });

  it("looks again after the recheck date", async () => {
    const d = await decide("gemini", flashLite, hydrogen, { ...passes, now: new Date("2026-12-20T13:00:00Z") });
    expect(d.verdict).toBe("changed");
  });

  it("lets the same model through when a different page says it", async () => {
    const d = await decide("gemini", flashLite, { ...hydrogen, evidenceUrl: "https://gemini.google/release-notes/" }, { ...passes, now: new Date("2026-11-22T13:00:00Z") });
    expect(d.verdict).toBe("changed");
  });

  it("covers only that model", async () => {
    const d = await decide("gemini", flashLite, { ...hydrogen, apiModelId: "gemini-4-helium" }, { ...passes, hasPrices: () => false, now: new Date("2026-11-22T13:00:00Z") });
    expect(d.verdict).toBe("unclear");
  });

  describe("GPT-5.6 Luna from OpenAI's out-of-date help pages (Dec 9, 2026)", () => {
    const luna = report({
      consumerName: "GPT-5.6 Luna",
      apiModelId: "gpt-5.6-luna",
      evidenceUrl: "https://help.openai.com/en/articles/20001354-gpt-6-and-other-models-in-chatgpt",
      evidenceQuote: "Free and Go users receive GPT-5.6 Luna and do not have access to GPT-5.6 Sol.",
    });
    const gpt6Luna = { model: "gpt-6-luna", sourceUrl: "https://help.openai.com/en/articles/6825453-chatgpt-release-notes" };
    const dec10 = new Date("2026-12-10T13:00:00Z");

    it("holds it back from the GPT-6 article and the Free tier FAQ", async () => {
      for (const evidenceUrl of [luna.evidenceUrl, "https://help.openai.com/en/articles/9275245?q=free"]) {
        const d = await decide("openai", gpt6Luna, { ...luna, evidenceUrl }, { ...passes, now: dec10 });
        expect(d, evidenceUrl).toMatchObject({ verdict: "unchanged", sourceUrl: gpt6Luna.sourceUrl });
        expect(d.verdict === "unchanged" && d.declined).toMatch(/gpt-5\.6-luna .* turned down 2026-12-09 until 2027-01-08/);
      }
    });

    it("goes back to the stale-page warning after Jan 8, 2027", async () => {
      const d = await decide("openai", gpt6Luna, luna, { ...passes, now: new Date("2027-01-09T13:00:00Z") });
      expect(d.verdict === "unclear" && d.reason).toMatch(/older version than gpt-6-luna/);
    });

    it("still warns when another page says it", async () => {
      const d = await decide("openai", gpt6Luna, { ...luna, evidenceUrl: gpt6Luna.sourceUrl }, { ...passes, now: dec10 });
      expect(d.verdict).toBe("unclear");
    });
  });
});

/** Just enough of Prisma for the check paths that don't switch (a switch goes through saveModel; see the .db test). */
function fakeDb(rows: RegistryRecord[]) {
  const updates: { id: string; confirmedAt: Date }[] = [];
  // WatcherJob rows, enough for claimJob/finishJob and the day's check spend.
  const jobs = new Map<string, { key: string; kind: string; status: string; attempts: number; startedAt: Date; costUsd: number | null }>();
  const db = {
    run: { findMany: async () => [], aggregate: async () => ({ _sum: { costUsd: null } }) },
    watcherJob: {
      create: async ({ data }: { data: { key: string; kind: string; status: string; startedAt: Date } }) => {
        if (jobs.has(data.key)) throw Object.assign(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" }));
        const row = { ...data, attempts: 1, costUsd: null };
        jobs.set(data.key, row);
        return row;
      },
      findUnique: async ({ where }: { where: { key: string } }) => jobs.get(where.key) ?? null,
      findMany: async ({ where }: { where: { kind: string; key: { startsWith: string } } }) =>
        [...jobs.values()].filter((j) => j.kind === where.kind && j.key.startsWith(where.key.startsWith)),
      updateMany: async ({ where, data }: { where: { key: string; attempts: number; status: string }; data: { status: string; startedAt: Date } }) => {
        const j = jobs.get(where.key);
        if (!j || j.attempts !== where.attempts || j.status !== where.status) return { count: 0 };
        Object.assign(j, { status: data.status, startedAt: data.startedAt, attempts: j.attempts + 1 });
        return { count: 1 };
      },
      update: async ({ where, data }: { where: { key: string }; data: { status: string; costUsd: number | null } }) => Object.assign(jobs.get(where.key)!, data),
    },
    event: { findFirst: async () => null },
    modelRegistry: {
      findFirst: async ({ where }: { where: { provider: ProviderId } }) => rows.find((r) => r.provider === where.provider && !r.retiredAt) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: { confirmedAt: Date } }) => {
        updates.push({ id: where.id, confirmedAt: data.confirmedAt });
        const row = rows.find((r) => r.id === where.id)!;
        row.confirmedAt = data.confirmedAt;
        return row;
      },
    },
  } as unknown as PrismaClient;
  return { db, updates };
}

const row = (provider: ProviderId, model: string, confirmedAt = "2026-11-09T13:00:00Z"): RegistryRecord => ({
  id: `row-${provider}`,
  provider,
  model,
  effortLevel: "low",
  searchSetting: "web_search",
  locationMode: "parameter",
  confirmedAt: new Date(confirmedAt),
  isGuess: provider === "grok",
  sourceUrl: provider === "grok" ? "https://docs.x.ai/developers/models" : "https://claude.com/pricing",
  note: "old note",
  activeFrom: new Date("2026-11-07T00:00:00Z"),
  retiredAt: null,
});

const same = (cost = 0.02): CheckOutput => ({ report: report({ sameAsCurrent: true }), costUsd: cost, searches: 2, sources: [], model: "gpt-6-luna" });

describe("runModelWatcher (no switch)", () => {
  const now = new Date("2026-11-10T13:00:00Z");
  const rows = () => [row("claude", "claude-sonnet-5-5"), row("openai", "gpt-6-luna"), row("gemini", "gemini-3.5-flash-lite"), row("grok", "grok-4.3")];

  it("refreshes only confirmedAt when nothing changed, for every provider", async () => {
    const { db, updates } = fakeDb(rows());
    const check = vi.fn(async () => same());
    const r = await runModelWatcher(db, { now, check });
    expect(check).toHaveBeenCalledTimes(4);
    expect(r.providers.map((p) => p.outcome)).toEqual(["unchanged", "unchanged", "unchanged", "unchanged"]);
    expect(updates).toHaveLength(4);
    expect(updates.every((u) => u.confirmedAt === now)).toBe(true);
    expect(r.checkCostUsd).toBeCloseTo(0.08);
  });

  it("does nothing the second time in a day (every deploy runs the cron)", async () => {
    const { db } = fakeDb(rows());
    const check = vi.fn(async () => same());
    await runModelWatcher(db, { now, check });
    const again = await runModelWatcher(db, { now: new Date("2026-11-10T18:00:00Z"), check });
    expect(check).toHaveBeenCalledTimes(4);
    expect(again.providers.every((p) => p.outcome === "skipped" && /already checked today/.test(p.reason!))).toBe(true);
    // The next day checks again.
    await runModelWatcher(db, { now: new Date("2026-11-11T13:00:00Z"), check });
    expect(check).toHaveBeenCalledTimes(8);
  });

  it("stops checking at the daily check cap", async () => {
    const { db } = fakeDb(rows());
    const r = await runModelWatcher(db, { now, checkCapUsd: 0.05, check: async () => same(0.03) });
    expect(r.providers.map((p) => p.outcome)).toEqual(["unchanged", "unchanged", "skipped", "skipped"]);
    expect(r.providers[2].reason).toMatch(/check cap/);
  });

  it("keeps going when one provider fails", async () => {
    const { db } = fakeDb(rows());
    const r = await runModelWatcher(db, {
      now,
      check: async (p) => {
        if (p === "openai") throw new Error("search down");
        return same();
      },
    });
    expect(r.providers.map((p) => p.outcome)).toEqual(["unchanged", "failed", "unchanged", "unchanged"]);
  });

  it("leaves the list alone and doesn't confirm on unclear evidence", async () => {
    const { db, updates } = fakeDb(rows());
    const r = await runModelWatcher(db, {
      now,
      providers: ["grok"],
      check: async () => ({ ...same(), report: report({ apiModelId: "grok-5", evidenceUrl: "https://someblog.example/grok" }) }),
    });
    expect(r.providers[0]).toMatchObject({ outcome: "unclear", model: "grok-4.3" });
    expect(updates).toHaveLength(0);
  });

  it("pays for an unclear check once a day, not on every deploy", async () => {
    const { db } = fakeDb(rows());
    const check = vi.fn(async () => ({ ...same(0.4), report: report({ apiModelId: "grok-5", evidenceUrl: "https://someblog.example/grok" }) }));
    await runModelWatcher(db, { now, providers: ["grok"], check });
    const again = await runModelWatcher(db, { now: new Date("2026-11-10T18:00:00Z"), providers: ["grok"], check });
    expect(check).toHaveBeenCalledTimes(1);
    expect(again.providers[0]).toMatchObject({ outcome: "skipped", reason: expect.stringMatching(/already checked today/) });
  });

  it("counts earlier runs' checks against the day's check cap", async () => {
    const { db } = fakeDb(rows());
    // The first run of the day checks claude and openai, then dies (a deploy).
    await runModelWatcher(db, { now, providers: ["claude", "openai"], check: async () => same(0.45) });
    const r = await runModelWatcher(db, { now: new Date("2026-11-10T14:00:00Z"), checkCapUsd: 1, check: async () => same(0.45) });
    expect(r.checkCostUsd).toBeCloseTo(0.9 + 0.45);
    expect(r.providers.map((p) => p.outcome)).toEqual(["skipped", "skipped", "unchanged", "skipped"]);
    expect(r.providers[3].reason).toMatch(/check cap/);
  });

  it("doesn't switch to a model that fails its trial question, and counts what the trial cost", async () => {
    const { db, updates } = fakeDb(rows());
    const trial = vi.fn(async () => ({ ok: false as const, reason: "other: 400 thinking.type", costUsd: 0.05 }));
    const r = await runModelWatcher(db, { now, providers: ["claude"], check: async () => ({ ...same(), report: report() }), trial, ...deps });
    expect(trial).toHaveBeenCalledWith("claude", expect.objectContaining({ model: "claude-sonnet-6", effortLevel: "low", locationMode: "parameter" }));
    expect(r.providers[0]).toMatchObject({ outcome: "unclear", model: "claude-sonnet-5-5", reason: expect.stringMatching(/claude-sonnet-6 .*failed a trial question.*400 thinking/) });
    expect(updates).toHaveLength(0);
    expect(r.checkCostUsd).toBeCloseTo(0.07);
  });

  it("asks no trial question when nothing changed", async () => {
    const { db } = fakeDb(rows());
    const trial = vi.fn();
    await runModelWatcher(db, { now, check: async () => same(), trial });
    expect(trial).not.toHaveBeenCalled();
  });

  it("dayStart is midnight UTC", () => {
    expect(dayStart(new Date("2026-11-10T23:59:00-06:00")).toISOString()).toBe("2026-11-11T00:00:00.000Z");
  });
});

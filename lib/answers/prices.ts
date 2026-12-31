/**
 * Published API prices used to compute the cost of each answer. One row per
 * price, each with its source, the date it was checked, and (when a change is
 * announced) the dates it applies. Update a row when
 * a provider changes its price; stored answers keep the ids they were priced
 * with.
 *
 * Grok isn't priced from here: xAI reports each response's charge
 * (`usage.cost_in_usd_ticks`), which is recorded as-is. Its rows are kept for
 * reference and for checking that figure.
 */

export interface PriceRow {
  id: string;
  provider: "claude" | "openai" | "gemini" | "grok";
  /** Model the row applies to, or "*" for every model of that provider. */
  model: string;
  item: "input" | "cached_input" | "cache_write" | "output" | "search";
  /** USD per 1M tokens for token items; USD per call for "search". */
  usd: number;
  unit: "per_1m_tokens" | "per_call";
  source: string;
  checked: string;
  /** First day (UTC, inclusive) the price applies; open-ended when absent. */
  from?: string;
  /** Last day (UTC, inclusive) the price applies; open-ended when absent. */
  until?: string;
  note?: string;
}

const CLAUDE_PRICING = "https://platform.claude.com/docs/en/about-claude/pricing";
const OPENAI_PRICING = "https://developers.openai.com/api/docs/pricing";
const GEMINI_PRICING = "https://aistudio.google.com/docs/pricing";
const XAI_PRICING = "https://docs.x.ai/developers/pricing";

export const PRICES: PriceRow[] = [
  // Claude Sonnet 5.5
  { id: "claude-sonnet-5-5:input", provider: "claude", model: "claude-sonnet-5-5", item: "input", usd: 2, unit: "per_1m_tokens", source: CLAUDE_PRICING, checked: "2026-11-06" },
  { id: "claude-sonnet-5-5:cache_write", provider: "claude", model: "claude-sonnet-5-5", item: "cache_write", usd: 2.5, unit: "per_1m_tokens", source: CLAUDE_PRICING, checked: "2026-11-06", note: "5-minute cache writes" },
  { id: "claude-sonnet-5-5:cached_input", provider: "claude", model: "claude-sonnet-5-5", item: "cached_input", usd: 0.1, unit: "per_1m_tokens", source: CLAUDE_PRICING, checked: "2026-11-06" },
  { id: "claude-sonnet-5-5:output", provider: "claude", model: "claude-sonnet-5-5", item: "output", usd: 10, unit: "per_1m_tokens", source: CLAUDE_PRICING, checked: "2026-11-06" },
  // Claude Sonnet 5.6 (Free plan default since Dec 21, 2026). Same prices as 5.5.
  { id: "claude-sonnet-5-6:input", provider: "claude", model: "claude-sonnet-5-6", item: "input", usd: 2, unit: "per_1m_tokens", source: CLAUDE_PRICING, checked: "2026-12-31" },
  { id: "claude-sonnet-5-6:cache_write", provider: "claude", model: "claude-sonnet-5-6", item: "cache_write", usd: 2.5, unit: "per_1m_tokens", source: CLAUDE_PRICING, checked: "2026-12-31", note: "5-minute cache writes" },
  { id: "claude-sonnet-5-6:cached_input", provider: "claude", model: "claude-sonnet-5-6", item: "cached_input", usd: 0.1, unit: "per_1m_tokens", source: CLAUDE_PRICING, checked: "2026-12-31" },
  { id: "claude-sonnet-5-6:output", provider: "claude", model: "claude-sonnet-5-6", item: "output", usd: 10, unit: "per_1m_tokens", source: CLAUDE_PRICING, checked: "2026-12-31", note: "Includes thinking tokens" },
  { id: "claude:search", provider: "claude", model: "*", item: "search", usd: 0.01, unit: "per_call", source: CLAUDE_PRICING, checked: "2026-11-06", note: "$10 per 1,000 searches; results are billed as input tokens" },

  // OpenAI GPT-6 Luna
  { id: "gpt-6-luna:input", provider: "openai", model: "gpt-6-luna", item: "input", usd: 0.1, unit: "per_1m_tokens", source: OPENAI_PRICING, checked: "2026-11-06" },
  { id: "gpt-6-luna:cached_input", provider: "openai", model: "gpt-6-luna", item: "cached_input", usd: 0.01, unit: "per_1m_tokens", source: OPENAI_PRICING, checked: "2026-11-06" },
  { id: "gpt-6-luna:output", provider: "openai", model: "gpt-6-luna", item: "output", usd: 0.5, unit: "per_1m_tokens", source: OPENAI_PRICING, checked: "2026-11-06" },
  { id: "openai:search", provider: "openai", model: "*", item: "search", usd: 0.01, unit: "per_call", source: OPENAI_PRICING, checked: "2026-11-06", note: "Web search (all models): $10 per 1,000 calls, search content tokens billed at model rates. Counted per search action; opening or finding in a page isn't a search." },

  // Gemini 3.6 Flash: token prices double on Jan 1, 2027.
  { id: "gemini-3.6-flash:input", provider: "gemini", model: "gemini-3.6-flash", item: "input", usd: 0.75, unit: "per_1m_tokens", source: GEMINI_PRICING, checked: "2026-11-07", until: "2026-12-31" },
  { id: "gemini-3.6-flash:cached_input", provider: "gemini", model: "gemini-3.6-flash", item: "cached_input", usd: 0.075, unit: "per_1m_tokens", source: GEMINI_PRICING, checked: "2026-11-07", until: "2026-12-31", note: "Context caching; storage billed separately" },
  { id: "gemini-3.6-flash:output", provider: "gemini", model: "gemini-3.6-flash", item: "output", usd: 3.75, unit: "per_1m_tokens", source: GEMINI_PRICING, checked: "2026-11-07", until: "2026-12-31", note: "Includes thinking tokens" },
  { id: "gemini-3.6-flash:input@2027", provider: "gemini", model: "gemini-3.6-flash", item: "input", usd: 1.5, unit: "per_1m_tokens", source: GEMINI_PRICING, checked: "2026-11-07", from: "2027-01-01" },
  { id: "gemini-3.6-flash:cached_input@2027", provider: "gemini", model: "gemini-3.6-flash", item: "cached_input", usd: 0.15, unit: "per_1m_tokens", source: GEMINI_PRICING, checked: "2026-11-07", from: "2027-01-01", note: "Context caching; storage billed separately" },
  { id: "gemini-3.6-flash:output@2027", provider: "gemini", model: "gemini-3.6-flash", item: "output", usd: 7.5, unit: "per_1m_tokens", source: GEMINI_PRICING, checked: "2026-11-07", from: "2027-01-01", note: "Includes thinking tokens" },
  // Gemini 3.5 Flash-Lite (the free Gemini app's default since Oct 9, 2026). No announced change.
  { id: "gemini-3.5-flash-lite:input", provider: "gemini", model: "gemini-3.5-flash-lite", item: "input", usd: 0.3, unit: "per_1m_tokens", source: GEMINI_PRICING, checked: "2026-11-07" },
  { id: "gemini-3.5-flash-lite:cached_input", provider: "gemini", model: "gemini-3.5-flash-lite", item: "cached_input", usd: 0.03, unit: "per_1m_tokens", source: GEMINI_PRICING, checked: "2026-11-07", note: "Context caching; storage billed separately" },
  { id: "gemini-3.5-flash-lite:output", provider: "gemini", model: "gemini-3.5-flash-lite", item: "output", usd: 2.5, unit: "per_1m_tokens", source: GEMINI_PRICING, checked: "2026-11-07", note: "Includes thinking tokens" },
  { id: "gemini:search", provider: "gemini", model: "*", item: "search", usd: 0.014, unit: "per_call", source: GEMINI_PRICING, checked: "2026-11-07", note: "Grounding with Google Search: 5,000 free requests a month (shared across Gemini 3+ models; not on the free tier), then $14 per 1,000, capped at 1,500 a day. Google charges each search query the model runs, so it's counted per query. Recorded at list price, so it overstates cost inside the free allowance." },

  // xAI Grok 4.3 (reference only; xAI reports the charge itself)
  { id: "grok-4.3:input", provider: "grok", model: "grok-4.3", item: "input", usd: 1.25, unit: "per_1m_tokens", source: XAI_PRICING, checked: "2026-11-06", note: "Prompts under 200k tokens" },
  { id: "grok-4.3:cached_input", provider: "grok", model: "grok-4.3", item: "cached_input", usd: 0.2, unit: "per_1m_tokens", source: XAI_PRICING, checked: "2026-11-06" },
  { id: "grok-4.3:output", provider: "grok", model: "grok-4.3", item: "output", usd: 2.5, unit: "per_1m_tokens", source: XAI_PRICING, checked: "2026-11-06" },
  { id: "grok:search", provider: "grok", model: "*", item: "search", usd: 0.005, unit: "per_call", source: XAI_PRICING, checked: "2026-11-06", note: "$5 per 1,000 web_search calls" },
];

/** xAI bills in ticks: 1 USD = 10^10 ticks (docs.x.ai/developers/cost-tracking). */
export const XAI_TICKS_PER_USD = 1e10;

/**
 * The price row for a provider/model/item. Falls back to the provider's "*"
 * row. Throws when there's none, so an unpriced model is caught, not costed
 * at zero.
 */
export function priceFor(
  provider: PriceRow["provider"],
  model: string,
  item: PriceRow["item"],
  on: Date = new Date()
): PriceRow {
  const day = on.toISOString().slice(0, 10);
  const inForce = (p: PriceRow) =>
    (!p.from || p.from <= day) && (!p.until || day <= p.until);
  const row =
    PRICES.find((p) => p.provider === provider && p.model === model && p.item === item && inForce(p)) ??
    PRICES.find((p) => p.provider === provider && p.model === "*" && p.item === item && inForce(p));
  if (!row) throw new Error(`No ${item} price for ${provider} ${model} on ${day} in lib/answers/prices.ts`);
  return row;
}

interface TokenCounts {
  /** Uncached input tokens. */
  input: number;
  cachedInput?: number;
  cacheWrite?: number;
  output: number;
  searches: number;
}

/**
 * The highest price any row lists for `item`. Used when a model has no price
 * row: the provider has already billed the call by then, so throwing would
 * count it at nothing (task 6.6, security review L1).
 */
export function conservativePrice(item: PriceRow["item"]): PriceRow {
  const rows = PRICES.filter((p) => p.item === item);
  const usd = Math.max(...rows.map((p) => p.usd));
  return { ...rows[0], id: `fallback:${item}`, provider: rows[0].provider, model: "*", usd, note: "No price row for this model; counted at the highest listed price" };
}

function priceOrFallback(provider: PriceRow["provider"], model: string, item: PriceRow["item"], on: Date): PriceRow {
  try {
    return priceFor(provider, model, item, on);
  } catch (err) {
    console.warn(`[Prices] ${err instanceof Error ? err.message : err}; counting it at the highest listed ${item} price.`);
    return conservativePrice(item);
  }
}

/**
 * Cost of one answer from token counts and the prices in force on `on`. A
 * model with no price row is costed at the highest listed price rather than
 * failing a call that has already been paid for.
 */
export function computeCost(
  provider: PriceRow["provider"],
  model: string,
  counts: TokenCounts,
  on: Date = new Date()
): { usd: number; tokensUsd: number; searchUsd: number; priceIds: string[] } {
  const rows: PriceRow[] = [];
  const per1m = (item: PriceRow["item"], tokens: number) => {
    if (!tokens) return 0;
    const row = priceOrFallback(provider, model, item, on);
    rows.push(row);
    return (tokens / 1_000_000) * row.usd;
  };
  const tokensUsd =
    per1m("input", counts.input) +
    per1m("cached_input", counts.cachedInput ?? 0) +
    per1m("cache_write", counts.cacheWrite ?? 0) +
    per1m("output", counts.output);
  let searchUsd = 0;
  if (counts.searches) {
    const row = priceOrFallback(provider, model, "search", on);
    rows.push(row);
    searchUsd = counts.searches * row.usd;
  }
  return { usd: tokensUsd + searchUsd, tokensUsd, searchUsd, priceIds: rows.map((r) => r.id) };
}

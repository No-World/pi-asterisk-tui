import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { GitStatus } from "./git.ts";
import { emptyGitStatus } from "./git.ts";
import type { TurnSummary } from "./telemetry.ts";
import { finiteOrZero, formatProviderLabel } from "./utils.ts";

export interface FooterState {
	git: GitStatus;
	sessionStartEpoch: number;
	workingSince: number | undefined;
	lastDoneIn: number | undefined;
	/** Claude-style summary of the most recently settled agent run. */
	lastTurnSummary: TurnSummary | undefined;
	/** Output speed (tok/s) of the latest assistant message. */
	outputTps: number | null;
}

export interface UsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	/** Provider-reported total tokens (rate denominator for the blended $/M). */
	totalTokens: number;
	/** Cumulative cache hit rate: cacheRead / (input + cacheWrite + cacheRead). */
	cacheHitRate: number | undefined;
	/** Side-spend, mirroring pi's own "Tools/summaries" bucket in
	 * core/usage-totals.js: toolResult message usage (the tool's own LLM calls,
	 * e.g. subagents) plus compaction/branch_summary summarization calls, and
	 * usage entries an extension recorded through `pi.appendUsage()` under any
	 * kind other than `cache_warm` (pi names the source, e.g. "subagent").
	 * Real session cost, but not main-context accounting — never folded into
	 * the counters above, which stay assistant-only. */
	tools: SideSpendTotals;
	/** Prompt-cache warming (pi ≥1.5.1 `usage` entries of kind `cache_warm`):
	 * spend on this session's own prompt that no assistant message carries.
	 * Counted toward the session cost, not toward the token counters or the
	 * blended $/M rate, which would read a pure cache replay as a perfect hit
	 * rate. */
	warm: SideSpendTotals;
}

export interface SideSpendTotals {
	input: number;
	output: number;
	cost: number;
}

let usageCache: { key: string; totals: UsageTotals } | undefined;

function entriesKey(ctx: ExtensionContext): string {
	const entries = ctx.sessionManager.getEntries();
	const last = entries.at(-1);
	return `${entries.length}:${last?.id ?? ""}:${last?.timestamp ?? ""}`;
}

export function getUsageTotals(ctx: ExtensionContext): UsageTotals {
	const key = entriesKey(ctx);
	if (usageCache && usageCache.key === key) return usageCache.totals;

	const totals: UsageTotals = {
		input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, totalTokens: 0,
		cacheHitRate: undefined,
		tools: { input: 0, output: 0, cost: 0 },
		warm: { input: 0, output: 0, cost: 0 },
	};
	const addSideSpend = (bucket: SideSpendTotals, u: ToolResultMessage["usage"]) => {
		if (!u) return;
		// Mirror the main counters' convention: cacheWrite bills near full
		// price, so it counts toward the input-side figure.
		bucket.input += finiteOrZero(u.input) + finiteOrZero(u.cacheWrite);
		bucket.output += finiteOrZero(u.output);
		bucket.cost += finiteOrZero(u.cost?.total);
	};
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type === "message" && entry.message?.role === "assistant") {
			const m = entry.message as AssistantMessage;
			const u = m.usage;
			if (!u) continue;
			const input = finiteOrZero(u.input);
			const cacheRead = finiteOrZero(u.cacheRead);
			const cacheWrite = finiteOrZero(u.cacheWrite);
			// input matches /session's "uncached" total: cacheWrite is billed near full
			// price (fresh content), only cacheRead is discounted repeat content.
			totals.input += input + cacheWrite;
			totals.output += finiteOrZero(u.output);
			totals.cacheRead += cacheRead;
			totals.cacheWrite += cacheWrite;
			totals.cost += finiteOrZero(u.cost?.total);
			totals.totalTokens += finiteOrZero(u.totalTokens);
		} else if (entry.type === "message" && entry.message?.role === "toolResult") {
			addSideSpend(totals.tools, (entry.message as ToolResultMessage).usage);
		} else if (entry.type === "branch_summary" || entry.type === "compaction") {
			addSideSpend(totals.tools, entry.usage);
		} else if (entry.type === "usage") {
			// Same split pi's cost breakdown makes: cache warming is model-attributed
			// prompt spend; an extension's recorded usage (e.g. subagents) is side-spend.
			addSideSpend(entry.kind === "cache_warm" ? totals.warm : totals.tools, entry.usage);
		}
	}
	const promptTotal = totals.input + totals.cacheRead;
	if (promptTotal > 0) {
		totals.cacheHitRate = (totals.cacheRead / promptTotal) * 100;
	}

	usageCache = { key, totals };
	return totals;
}

export function invalidateUsageCache(): void {
	usageCache = undefined;
}

export function createInitialState(): FooterState {
	return {
		git: emptyGitStatus(),
		sessionStartEpoch: Date.now(),
		workingSince: undefined,
		lastDoneIn: undefined,
		lastTurnSummary: undefined,
		outputTps: null,
	};
}

export interface ModelMeta {
	provider: string;
	model: string;
	effort: string | undefined;
}

export function getModelMeta(
	ctx: ExtensionContext,
	getThinkingLevel: () => string,
	capitalizeProviderName = true,
): ModelMeta {
	const provider = formatProviderLabel(ctx.model?.provider, capitalizeProviderName);
	const model = ctx.model?.name ?? ctx.model?.id ?? "no-model";
	const reasoning = ctx.model?.reasoning ?? false;
	const effort = reasoning ? getThinkingLevel() : undefined;
	return { provider, model, effort };
}

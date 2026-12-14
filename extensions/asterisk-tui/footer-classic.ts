import type { ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { hostname as osHostname } from "node:os";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { OpenTuiConfig } from "./config.ts";
import type { InlineBorderContent } from "./editor.ts";
import type { IconGlyphs } from "./icons.ts";
import { resolveGlyphs, resolveIconMode } from "./icons.ts";
import type { GitStatus } from "./git.ts";
import {
	alignRight,
	basenamePath,
	cacheHitColor,
	effortColor,
	fitSegmentsByPriority,
	fmtTokens,
	formatCwd,
	formatDuration,
	formatInputBreakdown,
	providerColor,
	sanitizeStatus,
	shortHostname,
	stressColor,
	truncateBranch,
	truncatePath,
	type PrioritizedSegment,
} from "./utils.ts";
import type { FooterState, ModelMeta, UsageTotals } from "./state.ts";
import { getUsageTotals } from "./state.ts";

function renderBar(theme: Theme, pct: number, barWidth: number, ascii: boolean): string {
	const filled = Math.max(0, Math.min(barWidth, Math.round((pct / 100) * barWidth)));
	const empty = barWidth - filled;
	const color = stressColor(pct);
	const filledCell = ascii ? "#" : "█";
	const emptyCell = ascii ? "-" : "░";
	return (
		theme.fg("dim", "[") +
		theme.fg(color, filledCell.repeat(filled)) +
		theme.fg("dim", emptyCell.repeat(empty)) +
		theme.fg("dim", "]")
	);
}

/** Compact context form: icon + percentage, no bar or token counts. */
function renderContextCompact(theme: Theme, ctx: ExtensionContext, glyphs: IconGlyphs): string {
	const contextUsage = ctx.getContextUsage();
	const contextWindow = contextUsage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
	if (contextWindow <= 0) return "";
	const contextPct = contextUsage?.percent ?? 0;
	return `${theme.fg(stressColor(contextPct), glyphs.context)} ${theme.fg(stressColor(contextPct), `${contextPct.toFixed(1)}%`)}`;
}

function renderGitSegment(
	theme: Theme,
	git: GitStatus,
	glyphs: IconGlyphs,
	segments: OpenTuiConfig["footerSegments"],
	maxBranchLen: number,
): string {
	const parts: string[] = [];
	if (segments.gitBranch) {
		if (git.branch) {
			parts.push(theme.fg("mdLink", glyphs.git));
			parts.push(theme.fg("mdLink", truncateBranch(git.branch, maxBranchLen)));
		} else if (git.commit?.detached) {
			parts.push(theme.fg("warning", glyphs.git));
			parts.push(theme.fg("warning", "HEAD"));
			if (git.commit.oid) {
				const shortHash = git.commit.oid.slice(0, 7);
				const tag = git.commit.tag ? ` ${git.commit.tag}` : "";
				parts.push(theme.fg("dim", `${shortHash}${tag}`));
			}
		}
	}

	if (segments.gitStatus) {
		const statusIcons: string[] = [];
		// ponytail: always show count — `!1` not `!`, so 1 vs 100 is distinguishable.
		const addStatus = (count: number, glyph: string, color: ThemeColor) => {
			if (count > 0) statusIcons.push(theme.fg(color, `${glyph}${count}`));
		};
		addStatus(git.conflicted, glyphs.conflicted, "error");
		addStatus(git.deleted, glyphs.deleted, "error");
		addStatus(git.modified, glyphs.modified, "warning");
		addStatus(git.renamed, glyphs.renamed, "warning");
		addStatus(git.staged, glyphs.staged, "success");
		addStatus(git.untracked, glyphs.untracked, "muted");
		addStatus(git.stashed, glyphs.stashed, "muted");

		if (git.ahead > 0 && git.behind > 0) {
			statusIcons.push(theme.fg("warning", `${glyphs.diverged}${git.ahead}/${git.behind}`));
		} else if (git.ahead > 0) {
			statusIcons.push(theme.fg("success", `${glyphs.ahead}${git.ahead}`));
		} else if (git.behind > 0) {
			statusIcons.push(theme.fg("warning", `${glyphs.behind}${git.behind}`));
		}

		const statusBlock = statusIcons.join(" ");
		if (statusBlock) {
			parts.push(`${theme.fg("dim", "[")}${statusBlock}${theme.fg("dim", "]")}`);
		}
	}

	return parts.join(" ");
}

function renderTimerSegment(theme: Theme, state: FooterState, glyphs: IconGlyphs): string {
	if (state.workingSince !== undefined) {
		return `${theme.fg("accent", glyphs.working)} ${theme.fg("dim", "working")} ${theme.fg("accent", formatDuration(Date.now() - state.workingSince))}`;
	}
	if (state.lastDoneIn !== undefined) {
		const parts = [`${theme.fg("success", glyphs.done)} ${theme.fg("success", "done")} ${theme.fg("text", formatDuration(state.lastDoneIn))}`];
		const summary = state.lastTurnSummary;
		if (summary) {
			if (summary.thinkingMs > 0) {
				parts.push(`${theme.fg("thinkingText", "✻")} ${theme.fg("text", formatDuration(summary.thinkingMs))}`);
			}
			if (summary.toolCalls > 0) {
				const allBash = summary.bashCalls === summary.toolCalls;
				const word = allBash
					? `shell command${summary.toolCalls > 1 ? "s" : ""}`
					: `tool${summary.toolCalls > 1 ? "s" : ""}`;
				parts.push(`${theme.fg("text", String(summary.toolCalls))} ${theme.fg("muted", word)}`);
			}
		}
		return parts.join(` ${theme.fg("dim", "·")} `);
	}
	return "";
}

function renderContextBar(
	theme: Theme,
	ctx: ExtensionContext,
	width: number,
	glyphs: IconGlyphs,
	iconMode: OpenTuiConfig["icons"]["mode"],
): string {
	const contextUsage = ctx.getContextUsage();
	const contextWindow = contextUsage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
	const contextTokens = contextUsage?.tokens ?? 0;
	const contextPct = contextUsage?.percent ?? 0;

	// ponytail: render 0% bar once we know the window — keeps the right side
	// populated instead of collapsing everything left in an empty session.
	if (contextWindow <= 0) return "";

	const pctText = theme.fg(stressColor(contextPct), `${contextPct.toFixed(1)}%`);
	const ctxText = `${theme.fg("text", fmtTokens(contextTokens))}${theme.fg("dim", "/")}${theme.fg("text", fmtTokens(contextWindow))}`;
	const contextIcon = theme.fg(stressColor(contextPct), glyphs.context);
	// Cap the bar at `width - reserved` (with a floor of 4) so the full form
	// never forces the left segments out before compact/drop logic kicks in.
	const reserved = visibleWidth(contextIcon) + visibleWidth(pctText) + visibleWidth(ctxText) + 5 + 2;
	const barWidth = Math.max(4, Math.min(12, width - reserved));
	return `${contextIcon} ${renderBar(theme, contextPct, barWidth, resolveIconMode(iconMode) === "ascii")} ${pctText} ${theme.fg("dim", "·")} ${ctxText}`;
}

function renderStatsBlock(
	theme: Theme,
	totals: UsageTotals,
	glyphs: IconGlyphs,
	segments: OpenTuiConfig["footerSegments"],
): string {
	const stats: string[] = [];
	if (segments.tokens) {
		stats.push(theme.fg("accent", `${glyphs.input} ${formatInputBreakdown(totals.input, totals.cacheRead)}`));
		stats.push(theme.fg("success", `${glyphs.output} ${fmtTokens(totals.output)}`));
		// ponytail: hide cache-hit rate when the provider never reported cache
		// tokens — avoids a misleading "0%" on providers without prompt caching.
		const hasCacheTokens = totals.cacheRead > 0 || totals.cacheWrite > 0;
		if (hasCacheTokens && totals.cacheHitRate !== undefined) {
			stats.push(theme.fg(cacheHitColor(totals.cacheHitRate), `${glyphs.cacheHit} ${totals.cacheHitRate.toFixed(1)}%`));
		}
	}
	if (segments.cost !== "off") {
		// Session cost as pi's /session reports it: assistant usage plus prompt-cache warming.
		let costText = `${glyphs.cost} $${(totals.cost + totals.warm.cost).toFixed(3)}`;
		// Blended rate stays assistant-only: a cache replay would read as a perfect hit.
		if (segments.cost === "cost+rate" && totals.totalTokens > 0) {
			costText += ` · $${(totals.cost / (totals.totalTokens / 1_000_000)).toFixed(2)}/M`;
		}
		// Side-spend (tools/summaries) rides the same segment, dimmed: zero
		// side-spend renders exactly as before.
		if (totals.tools.cost > 0) {
			costText += theme.fg("dim", `+$${totals.tools.cost.toFixed(3)} tools`);
		}
		stats.push(theme.fg("warning", costText));
	}

	return stats.join(` ${theme.fg("dim", "|")} `);
}

function renderExtensionStatusLines(
	theme: Theme,
	extensionStatuses: ReadonlyMap<string, string>,
	glyphs: IconGlyphs,
	width: number,
): string[] {
	const statuses = Array.from(extensionStatuses.entries())
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, text]) => sanitizeStatus(text))
		.filter((text) => text.length > 0);
	if (statuses.length === 0) return [];

	const separator = ` ${theme.fg("dim", "|")} `;
	const statusText = statuses.map((status) => theme.fg("muted", status)).join(separator);
	const line = `${theme.fg("mdLink", glyphs.extensions)} ${statusText}`;
	return wrapTextWithAnsi(line, width);
}

export interface FooterHooks {
	setRequestRender: (fn: (() => void) | undefined) => void;
	scheduleGitRefresh: () => void;
}

export interface ClassicFooterHandle {
	cleanup(): void;
	/** Inline footer provider: classic content drawn in the editor borders. */
	inline: InlineBorderContent;
}

interface ClassicParts {
	locationParts: PrioritizedSegment[];
	timerSeg: string;
	contextText: string;
	contextCompact: string | undefined;
	modelBlock: string;
	statsBlock: string;
}

/** One pass of classic-footer content, shared by the row renderer and the
 * inline (editor-border) renderer so both stay in lockstep. */
function collectClassicParts(
	theme: Theme,
	ctx: ExtensionContext,
	state: FooterState,
	config: OpenTuiConfig,
	glyphs: IconGlyphs,
	meta: ModelMeta,
	totals: UsageTotals,
	width: number,
): ClassicParts {
	const segments = config.footerSegments;
	const locationParts: PrioritizedSegment[] = [];
	if (segments.cwd) {
		const maxCwd = Math.min(30, Math.max(10, Math.floor(width * 0.4)));
		const cwd = formatCwd(ctx.sessionManager.getCwd());
		const cwdPrefix = `${theme.fg("mdLink", glyphs.cwd)} `;
		const accent = (text: string) => theme.fg("accent", text);
		locationParts.push({
			text: `${cwdPrefix}${accent(truncatePath(cwd, maxCwd))}`,
			compactText: `${cwdPrefix}${accent(truncatePath(basenamePath(cwd), maxCwd))}`,
			priority: 0,
			truncate: (_text, maxWidth, ellipsis) => {
				const pathWidth = maxWidth - visibleWidth(cwdPrefix);
				if (pathWidth <= visibleWidth(ellipsis)) {
					return truncateToWidth(`${cwdPrefix}${accent(basenamePath(cwd))}`, maxWidth, ellipsis);
				}
				return `${cwdPrefix}${accent(truncatePath(basenamePath(cwd), pathWidth))}`;
			},
		});
	}
	if (segments.hostname) {
		const shortHost = shortHostname(osHostname());
		if (shortHost) {
			locationParts.push({
				text: `${theme.fg("dim", glyphs.hostname)} ${theme.fg("accent", shortHost)}`,
				priority: 1,
			});
		}
	}
	if (segments.sessionName) {
		const sessionName = ctx.sessionManager.getSessionName();
		if (sessionName) {
			locationParts.push({
				text: `${theme.fg("dim", glyphs.session)} ${theme.fg("text", truncateToWidth(sessionName, 24, theme.fg("dim", "...")))}`,
				priority: 2,
			});
		}
	}
	// Budget the branch length via the packer: render the full name first,
	// then re-render with a smaller cap when the segment must shrink.
	const renderGit = (branchMax: number) =>
		renderGitSegment(theme, state.git, glyphs, segments, branchMax);
	const gitSeg = renderGit(Number.POSITIVE_INFINITY);
	if (gitSeg) {
		const branch = state.git.branch ?? "";
		// Everything in the segment except the branch text itself.
		const decoW = branch ? Math.max(0, visibleWidth(gitSeg) - branch.length) : 0;
		locationParts.push({
			text: gitSeg,
			priority: 3,
			truncate: branch
			? (_text, maxWidth): string => {
				const budget = maxWidth - decoW;
				// Below the ellipsis threshold, drop the segment so the packer
				// makes progress instead of spinning on a floor.
				return budget > 3 ? renderGit(budget) : "";
			}
			: undefined,
		});
	}
	const timerSeg = renderTimerSegment(theme, state, glyphs);

	// The context bar competes with the left segments for the same row:
	// full bar first, then the compact icon+pct form, then dropped.
	let contextText = "";
	let contextCompact: string | undefined;
	if (segments.context) {
		contextText = renderContextBar(theme, ctx, width, glyphs, config.icons.mode);
		const compact = renderContextCompact(theme, ctx, glyphs);
		if (compact && visibleWidth(compact) < visibleWidth(contextText)) {
			contextCompact = compact;
		}
	}

	const modelParts: string[] = [];
	modelParts.push(theme.fg("mdLink", glyphs.model));
	if (meta.provider && meta.provider !== "Unknown") {
		modelParts.push(theme.fg(providerColor(ctx.model?.provider ?? "none"), meta.provider));
	}
	// With thinking active the model name joins the effort segment's color
	// (matching the editor border) instead of the plain text color.
	const activeEffort = meta.effort && meta.effort !== "off" ? meta.effort : undefined;
	modelParts.push(theme.fg(activeEffort ? effortColor(activeEffort) : "text", meta.model));
	if (activeEffort) {
		modelParts.push(theme.fg(effortColor(activeEffort), `${glyphs.thinking} ${activeEffort}`));
	}
	const modelBlock = modelParts.join(theme.fg("dim", " · "));

	const statsBlock = renderStatsBlock(theme, totals, glyphs, segments);

	return { locationParts, timerSeg, contextText, contextCompact, modelBlock, statsBlock };
}

function fitInlineSegments(
	parts: readonly PrioritizedSegment[],
	width: number,
	theme: Theme,
): string {
	const separator = theme.fg("dim", " · ");
	const separatorReserve = Math.max(0, parts.length - 1) * Math.max(0, visibleWidth(separator) - 1);
	return fitSegmentsByPriority(
		parts,
		Math.max(0, width - separatorReserve),
		theme.fg("dim", "..."),
	).join(separator);
}

export function installClassicFooter(
	ctx: ExtensionContext,
	getState: () => FooterState,
	getConfig: () => OpenTuiConfig,
	getModelMeta: () => ModelMeta,
	hooks: FooterHooks,
): ClassicFooterHandle {
	let footerTheme: Theme | undefined;
	ctx.ui.setFooter((tui, theme, footerData) => {
		footerTheme = theme;
		hooks.setRequestRender(() => tui.requestRender());
		const unsubBranch = footerData.onBranchChange(() => {
			hooks.scheduleGitRefresh();
			tui.requestRender();
		});

		return {
			dispose() {
				unsubBranch();
				hooks.setRequestRender(undefined);
			},
			invalidate() {},
			render(width: number): string[] {
				if (width <= 0) return [""];
				const state = getState();
				const config = getConfig();
				const glyphs = resolveGlyphs(config.icons.mode);
				const segments = config.footerSegments;
				const meta = getModelMeta();
				const totals = getUsageTotals(ctx);
				const parts = collectClassicParts(theme, ctx, state, config, glyphs, meta, totals, width);

				// Inline mode: the two main rows live in the editor borders; only
				// extension status rows remain below the editor.
				if (config.inlineFooter) {
					return segments.extensionStatuses
						? renderExtensionStatusLines(theme, footerData.getExtensionStatuses(), glyphs, width)
						: [];
				}

				const allParts: PrioritizedSegment[] = [...parts.locationParts];
				if (parts.timerSeg) allParts.push({ text: parts.timerSeg, priority: 1 });
				if (parts.contextText) {
					// ponytail: priority 4 sheds before git/timer/cwd.
					allParts.push({ text: parts.contextText, compactText: parts.contextCompact, priority: 4 });
				}

				const fitted = fitSegmentsByPriority(allParts, width, theme.fg("dim", "..."));
				const fittedContext = parts.contextText ? fitted.pop() ?? "" : "";
				const line1 = alignRight(fitted.join(" "), fittedContext, width, theme);
				const line2 = alignRight(parts.modelBlock, parts.statsBlock, width, theme);

				const mainLines = [line1, line2]
					.map((line) => truncateToWidth(line, width, theme.fg("dim", "...")));
				return segments.extensionStatuses
					? [
						...mainLines,
						...renderExtensionStatusLines(
							theme,
							footerData.getExtensionStatuses(),
							glyphs,
							width,
						),
					]
					: mainLines;
			},
		};
	});

	return {
		cleanup() {
			ctx.ui.setFooter(undefined);
		},
		inline: {
			enabled: () => getConfig().inlineFooter,
			render(kind, budget) {
				if (!getConfig().inlineFooter || !footerTheme) return undefined;
				const theme = footerTheme;
				const state = getState();
				const config = getConfig();
				const glyphs = resolveGlyphs(config.icons.mode);
				const meta = getModelMeta();
				const totals = getUsageTotals(ctx);
				const parts = collectClassicParts(theme, ctx, state, config, glyphs, meta, totals, budget);

				if (kind === "top") {
					// Right block (model) survives; the left location segments shrink
					// through the packer and drop before the model ever truncates.
					const right = parts.modelBlock;
					const rightW = visibleWidth(right);
					if (rightW > budget) {
						return { left: "", right: truncateToWidth(right, budget, theme.fg("dim", "...")) };
					}
					const leftBudget = budget - rightW - 1;
					return { left: fitInlineSegments(parts.locationParts, leftBudget, theme), right };
				}

				// Bottom: stats (plus compact context) on the right; the left cell
				// carries the done summary only — while working, the editor's
				// top-border status owns the live indicator… unless the workingStatus
				// mode has no border ("line"), in which case the working timer falls
				// back here so the state is never invisible.
				const rightBits = [parts.contextCompact ?? "", parts.statsBlock].filter((b) => b.length > 0);
				const right = rightBits.join(theme.fg("dim", " · "));
				const suppressTimer = state.workingSince !== undefined && config.workingStatus !== "line";
				const left = suppressTimer ? "" : parts.timerSeg;
				if (visibleWidth(right) > budget) {
					return { left: "", right: truncateToWidth(right, budget, theme.fg("dim", "...")) };
				}
				const leftBudget = budget - visibleWidth(right) - 1;
				return { left: truncateToWidth(left, Math.max(0, leftBudget), ""), right };
			},
		},
	};
}

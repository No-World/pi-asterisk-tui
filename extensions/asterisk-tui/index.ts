import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { type OpenTuiConfig, type CollapseMode, BUILTIN_TOOLS, DEFAULT_CONFIG, ensureConfigExists, loadConfig, normalizeTurnCollapse, saveConfig, thoughtExpanded, type ToolOverride } from "./config.ts";
import { ensureHideThinkingDefault, readHideThinkingBlock, writeHideThinkingBlock } from "./pi-settings.ts";
import {
	installTurnCollapse,
	setAgentActive,
	setCollapseOptions,
	setThinkingDurations,
	setThoughtPreference,
	setTurnCollapseTheme,
	toggleExpandAll,
	uninstallTurnCollapse,
} from "./turn-collapse.ts";
import { installEditor, type WorkingStatusIndicator } from "./editor.ts";
import { autoIconHintText, shouldShowAutoIconHint } from "./icons.ts";
import { installFooter, type FooterHandle } from "./footer.ts";
import { installHeader } from "./header.ts";
import { emptyGitStatus, readGitStatus } from "./git.ts";
import { SessionLifecycle } from "./session-lifecycle.ts";
import { registerSettingsCommand } from "./settings-command.ts";
import { installSelectionCopy, setSelectionCopyMode, setSelectionTabWidth, setSelectionTrimPadding } from "./selection-copy.ts";
import { installThinkingClickExpand } from "./thinking-click.ts";
import {
	formatTurnTelemetry,
	formatWorkingBorderText,
	formatWorkingLineMessage,
	loadLastTelemetryEntry,
	persistTurnTelemetry,
	sumSessionTelemetry,
	TELEMETRY_ENTRY_TYPE,
	TurnTelemetryTracker,
	type WorkingContentSource,
} from "./telemetry.ts";
import {
	createInitialState,
	getModelMeta,
	invalidateUsageCache,
	type FooterState,
} from "./state.ts";
import { formatDuration, piVersionAtLeast, truncateToWidth } from "./utils.ts";
import { resolveGlyphs } from "./icons.ts";

function isInteractiveLaunch(): boolean {
	if (!process.stdout.isTTY) return false;
	const args = process.argv.slice(2);
	const nonInteractiveFlags = ["-p", "--print", "--help", "-h", "--version", "-v", "--list-models", "--export"];
	for (const arg of args) {
		if (nonInteractiveFlags.includes(arg)) return false;
		if (arg.startsWith("--mode")) return false;
	}
	return true;
}

type PendingUiChange = "install" | "uninstall" | "reinstall";

export function getPendingUiChange(enabled: boolean, active: boolean): PendingUiChange | undefined {
	if (enabled === active) return undefined;
	return enabled ? "install" : "uninstall";
}

function isTuiContext(ctx: ExtensionContext): boolean {
	try {
		const mode = (ctx as ExtensionContext & { mode?: string }).mode;
		return ctx.hasUI && (mode === undefined || mode === "tui");
	} catch {
		return false;
	}
}

export default function (pi: ExtensionAPI) {
	const sessionLifecycle = new SessionLifecycle();
	const state: FooterState = createInitialState();
	const turnTelemetry = new TurnTelemetryTracker();

	let config: OpenTuiConfig = structuredClone(DEFAULT_CONFIG);
	let active = false;
	let lastCtx: ExtensionContext | undefined;
	let requestFooterRender: (() => void) | undefined;
	let workingTimer: ReturnType<typeof setInterval> | undefined;
	let cleanupHeader: (() => void) | undefined;
	let footerHandle: FooterHandle | undefined;
	let cleanupThinkingClick: (() => void) | undefined;
	let cleanupSelectionCopy: (() => void) | undefined;
	let cleanupTurnCollapse: (() => void) | undefined;
	let editor: ReturnType<typeof installEditor> | undefined;
	let pendingUiChange: PendingUiChange | undefined;
	let expandAllStatusTimer: ReturnType<typeof setTimeout> | undefined;

	// Shortcuts register once per extension load, so the key is read from disk
	// here (session_start reloads config for everything else). The registered
	// key stays the single source of truth for dispatch AND the compressed-line
	// hint; config edits take effect after restart/reload.
	const expandAllLoadConfig = loadConfig();
	const shortcutApiAvailable = typeof pi.registerShortcut === "function";
	const registeredExpandAllKey = shortcutApiAvailable ? expandAllLoadConfig.turnCollapse.expandAllKey : "";
	if (registeredExpandAllKey !== "") {
		pi.registerShortcut(registeredExpandAllKey as Parameters<ExtensionAPI["registerShortcut"]>[0], {
			description: expandAllLoadConfig.settingsLanguage === "zh"
				? "展开/收起全部压缩行（普通模式）"
				: "Expand/collapse all compressed lines (regular mode)",
			handler: (ctx) => {
				const next = toggleExpandAll();
				if (next === undefined) return; // fullscreen keeps click-to-expand
				const zh = config.settingsLanguage === "zh";
				const action = next === "expanded"
					? (zh ? "已全部展开" : "expanded all compressed lines")
					: (zh ? "已收起压缩行" : "collapsed compressed lines");
				ctx.ui?.setStatus?.("asterisk-tui.expandAll", `✻ ${action}`);
				if (expandAllStatusTimer !== undefined) clearTimeout(expandAllStatusTimer);
				expandAllStatusTimer = setTimeout(() => {
					lastCtx?.ui?.setStatus?.("asterisk-tui.expandAll", undefined);
					expandAllStatusTimer = undefined;
				}, 2000);
			},
		});
	}

	// Transcript-native telemetry: the persisted custom entry renders in place
	// (live via entry_appended, on resume via transcript restore), replacing the
	// transient status notify whenever persistence is on. Registering happens
	// once per extension load; the renderer reads the live config so icon/
	// language changes apply to restored lines on the next render.
	if (typeof pi.registerEntryRenderer === "function") {
		pi.registerEntryRenderer(TELEMETRY_ENTRY_TYPE, (entry, _options, theme) => {
			if (!config.enabled || !config.telemetry.enabled || !config.telemetry.persist) return undefined;
			const telemetry = loadLastTelemetryEntry([entry]);
			if (!telemetry) return undefined;
			const message = formatTurnTelemetry(telemetry, theme, config.telemetry, config.icons.mode);
			return message ? new Text(message, 1, 0) : undefined;
		});
	}

	const getThinkingLevel = () => (sessionLifecycle.isCurrent() ? pi.getThinkingLevel() : "off");

	// Live values both working surfaces render from; the line shows the
	// per-message speed, the footer's speed segment stays run-average.
	const workingSource = (): WorkingContentSource => ({
		elapsedText: formatDuration(
			Math.max(0, Date.now() - (state.workingSince ?? Date.now()) - turnTelemetry.getToolBusyMs()),
		),
		runTps: turnTelemetry.getRunActiveTps(),
		runInputTokens: turnTelemetry.getRunInputTokens(),
		runCacheReadTokens: turnTelemetry.getRunCacheReadTokens(),
		runOutputTokens: turnTelemetry.getRunOutputTokens(),
		runCacheHitRate: turnTelemetry.getRunCacheHitRate(),
		runCostUsd: turnTelemetry.getRunCostUsd(),
		toolCount: turnTelemetry.getLiveToolCalls(),
	});

	// Working status rides the editor's top border: plain text painted with the
	// frame color, so it recolors with thinking-level / bash-mode borders. The
	// 250ms working timer drives tui.requestRender(), so the elapsed time and
	// degradation ladder refresh for free. Installed only while the workingStatus
	// mode includes the border ("line" keeps a plain frame).
	const borderWorkingIndicator: WorkingStatusIndicator = {
		renderInBorder: (width) => {
			if (config.workingStatus === "line") return "";
			if (!sessionLifecycle.isCurrent() || !active) return "";
			if (state.workingSince === undefined) return "";
			return truncateToWidth(workingBorderSnapshot, Math.max(0, width), "");
		},
		renderSpinnerInBorder: (width) => {
			if (config.workingStatus === "line") return "";
			if (!sessionLifecycle.isCurrent() || !active) return "";
			if (state.workingSince === undefined) return "";
			const glyphs = resolveGlyphs(config.icons.mode);
			return truncateToWidth(glyphs.working, Math.max(0, width), "");
		},
	};
	const applyWorkingStatusMode = () => {
		editor?.setFrameIndicator(config.workingStatus === "line" ? undefined : borderWorkingIndicator);
		// "border" hands pi's own retry/compaction indicators to the frame too;
		// "line"/"both" keep pi's status lines stock (ADR-0008).
		editor?.setEmbeddedWorkingStatusRouting(config.workingStatus === "border");
	};

	// "border" mode hands the live status to the frame: pi's working line is
	// hidden while running (pi re-shows it when idle, so re-assert per turn).
	let hidWorkingLine = false;
	const syncWorkingLineVisibility = () => {
		const setWorkingVisible = lastCtx?.ui?.setWorkingVisible;
		if (typeof setWorkingVisible !== "function") return;
		const shouldHide = state.workingSince !== undefined && config.workingStatus === "border";
		if (shouldHide) {
			hidWorkingLine = true;
			setWorkingVisible(false);
			// No re-feed needed here: pi's clear (setWorkingVisible →
			// clearStatusIndicator) lands on the lifecycle channel, which cannot
			// remove the extension-owned indicator (ADR-0008 merge semantics).
		} else if (hidWorkingLine) {
			hidWorkingLine = false;
			setWorkingVisible(true);
		}
	};

	const applyUi = (ctx: ExtensionContext) => {
		if (!isTuiContext(ctx)) return;
		if (!config.enabled) {
			uninstallUi(ctx);
			return;
		}
		if (!active) {
			cleanupHeader = installHeader(pi, ctx);
			footerHandle = installFooter(
				ctx,
				() => state,
				() => config,
				() => getModelMeta(ctx, getThinkingLevel, config.footerSegments.capitalizeProviderName),
				{
					setRequestRender: (fn) => {
						requestFooterRender = fn ?? undefined;
					},
					scheduleGitRefresh: () => {
						void scheduleGitRefresh(ctx);
					},
					// Native MCP counting on pi ≥0.99 (ADR-0009): config files are read
					// by the footer; runtime-registered servers come from the host. Both
					// probes are optional-chained so pi 0.85–0.98 keeps working.
					nativeMcp: {
						enabled: () => piVersionAtLeast("0.99.0"),
						projectTrusted: () =>
							(ctx as { isProjectTrusted?: () => boolean }).isProjectTrusted?.() ?? false,
						registeredServers: () => {
							const getServers = (pi as {
								getMcpServers?: () => { name: string; config?: { enabled?: boolean } }[];
							}).getMcpServers;
							if (typeof getServers !== "function") return [];
							try {
								return getServers().map((server) => ({
									name: server.name,
									enabled: server.config?.enabled !== false,
								}));
							} catch {
								return [];
							}
						},
					},
				},
			);
			editor = installEditor(pi, ctx, config.cursorStyle, config.fullscreen.wheelScrollLines);
			// Working status rides the editor's top border: plain text painted with
			// the frame color, so it recolors with thinking-level / bash-mode borders.
			// The working timer drives tui.requestRender(), so the elapsed
			// time and degradation ladder refresh for free.
			applyWorkingStatusMode();
			// Inline footer: classic rows drawn into the editor borders.
			editor.setInlineBorderContent(footerHandle?.inline);
			// Re-enabled mid-session: the collapse/click patches install here too
			// (session_start only covers fresh sessions).
			if (!cleanupThinkingClick) cleanupThinkingClick = installThinkingClickExpand();
			if (!cleanupSelectionCopy) cleanupSelectionCopy = installSelectionCopy();
			if (!cleanupTurnCollapse) {
				setTurnCollapseTheme(ctx.ui.theme);
				cleanupTurnCollapse = installTurnCollapse();
			}
			active = true;

			// ADR-0006: optimistic auto icons — when nerd glyphs are chosen without
			// explicit user intent, make the tofu failure mode self-diagnosing with a
			// one-time hint (persisted, never nags). Silent ASCII downgrades stay
			// silent: nothing looks broken, so there is nothing to diagnose.
			if (shouldShowAutoIconHint(config.icons.mode, config.icons.autoHintShown)) {
				ctx.ui.notify(autoIconHintText(config.settingsLanguage), "info");
				config.icons.autoHintShown = true;
				saveConfig(config);
			}
		}
	};

	const uninstallUi = (ctx: ExtensionContext) => {
		if (!isTuiContext(ctx)) return;
		// Cross-instance safety net: even when this instance never installed
		// the collapse patch (e.g. enabled=false at startup, then /reload), a
		// previous instance's container patch must be torn down too.
		uninstallTurnCollapse();
		if (active) {
			cleanupHeader?.();
			footerHandle?.cleanup();
			cleanupThinkingClick?.();
			cleanupSelectionCopy?.();
			cleanupTurnCollapse?.();
			editor?.cleanup();
			cleanupHeader = undefined;
			footerHandle = undefined;
			cleanupThinkingClick = undefined;
			cleanupSelectionCopy = undefined;
			cleanupTurnCollapse = undefined;
			editor = undefined;
			requestFooterRender = undefined;
			active = false;
		}
	};

	const scheduleGitRefresh = async (ctx: ExtensionContext) => {
		if (!sessionLifecycle.isCurrent()) return;
		const segs = config.footerSegments;
		if (!segs.gitBranch && !segs.gitStatus && !segs.gitCommit) {
			state.git = emptyGitStatus();
			requestFooterRender?.();
			return;
		}
		const generation = sessionLifecycle.currentGeneration();
		const cwd = ctx.cwd;
		const git = await readGitStatus(cwd, {
			readCommit: true,
			readTag: segs.gitCommit,
			readCounts: segs.gitStatus,
		});
		if (!sessionLifecycle.isCurrent(generation)) return;
		state.git = git;
		requestFooterRender?.();
	};

	const refreshInteractiveState = (ctx: ExtensionContext, project = false) => {
		if (!sessionLifecycle.isCurrent() || !ctx.hasUI) return;
		if (project) {
			void scheduleGitRefresh(ctx);
		}
		requestFooterRender?.();
	};

	const startWorkingTimer = () => {
		stopWorkingTimer();
		const tick = () => {
			if (!sessionLifecycle.isCurrent() || !active) return;
		// one 500ms cadence drives both surfaces: footer render + working
			// line message, so their numbers never visibly disagree
			updateWorkingLabel();
			requestFooterRender?.();
		};
		tick();
		workingTimer = setInterval(tick, 500);
		workingTimer.unref?.();
	};

	const stopWorkingTimer = () => {
		if (workingTimer) {
			clearInterval(workingTimer);
			workingTimer = undefined;
		}
	};

	// "⠴ Working… (7m 57s · ↓ 14.8k tokens · 3 tools)" — per-turn timer, output tokens, and
	// live tool count on the working indicator.
	// setWorkingMessage only swaps the label; pi's spinner frames stay untouched.
	// One 500ms snapshot drives BOTH working surfaces: the border renders on
	// every streaming repaint, so computing its text per render would put it a
	// beat ahead of the working line. The tick composes both strings once;
	// renderInBorder only truncates the cached text.
	let workingBorderSnapshot = "";
	const updateWorkingLabel = () => {
		const ctx = lastCtx;
		if (state.workingSince === undefined) return;
		const source = workingSource();
		const glyphs = resolveGlyphs(config.icons.mode);
		workingBorderSnapshot = formatWorkingBorderText(config.workingBorder, source, glyphs);
		// the HUD speed segment is session-average: refresh it on this tick
		const sessionTps = turnTelemetry.getSessionTps();
		if (sessionTps !== null) state.outputTps = sessionTps;
		if (config.workingStatus === "border" || !ctx?.ui?.setWorkingMessage) return;
		ctx.ui.setWorkingMessage(formatWorkingLineMessage(config.workingLine, source, glyphs));
	};
	const stopWorkingLabel = () => {
		lastCtx?.ui?.setWorkingMessage?.(); // restore default "Working..."
	};

	// Compress-anything feed: config → render walk. Thought visibility is
	// owned by turnCollapse.thought (asterisk-tui.json); pi's hideThinkingBlock is
	// only a mirror so pi-native rendering matches when the extension is off.
	const applyTurnCollapseConfig = (current: OpenTuiConfig, thought?: ToolOverride) => {
		// The hint mirrors the REGISTERED shortcut (mid-session config edits
		// cannot re-register), not the config value.
		const expandAllHint = registeredExpandAllKey === ""
			? undefined
			: registeredExpandAllKey + " " + (current.settingsLanguage === "zh" ? "展开" : "to expand");
		setCollapseOptions({
			mode: current.turnCollapse.mode,
			style: current.turnCollapse.style,
			tools: current.turnCollapse.tools,
			thought: thought ?? current.turnCollapse.thought,
			retryErrors: current.turnCollapse.retryErrors,
			liveThinking: current.turnCollapse.liveThinking,
			liveTools: current.turnCollapse.liveTools,
			expandAllHint,
		});
	};

	/** A previously ctrl+t-expanded pi flag upgrades an undecided (default) thought. */
	const resolveSessionThought = (current: OpenTuiConfig): ToolOverride => {
		if (readHideThinkingBlock() === false && current.turnCollapse.thought === "default") return "expand";
		return current.turnCollapse.thought;
	};

	/** Keeps pi's native flag mirroring the effective fold state (single write on change). */
	const syncThoughtMirror = (mode: CollapseMode, thought: ToolOverride): void => {
		const hidden = !thoughtExpanded(mode, thought);
		if (readHideThinkingBlock() !== hidden) writeHideThinkingBlock(hidden);
	};

	// Non-builtin (extension/MCP) tool names observed this session — persisted
	// so the settings panel lists them only once such tools actually exist.
	const observeToolName = (name: string) => {
		if (BUILTIN_TOOLS.includes(name)) return;
		if (config.turnCollapse.seenTools.includes(name)) return;
		config.turnCollapse = normalizeTurnCollapse({
			...config.turnCollapse,
			seenTools: [...config.turnCollapse.seenTools, name],
		});
		saveConfig(config);
	};

	const setThinkingLabel = (ctx: ExtensionContext | undefined, label: string) => {
		if (!ctx || !isTuiContext(ctx)) return;
		ctx.ui?.setHiddenThinkingLabel?.(label);
	};

	pi.on("session_start", async (_event, ctx) => {
		sessionLifecycle.start();
		lastCtx = ctx;
		state.sessionStartEpoch = Date.now();
		state.workingSince = undefined;
		state.lastDoneIn = undefined;
		state.lastTurnSummary = undefined;
		invalidateUsageCache();

		ensureConfigExists();
		config = loadConfig((msg, level) => ctx.ui.notify(msg, level));

		if (isInteractiveLaunch() && config.enabled) {
			// No startup clear-screen: `--resume`/session restore must not wipe the
		// user's existing scrollback (upstream c0f5b4a). The interactive gate
		// stays for the TUI-hook installs below.
			// Wrap the shared TuiAltScreen prototype once per process — covers
			// mode switches and sessions that start in regular mode.
			cleanupThinkingClick?.();
			cleanupThinkingClick = installThinkingClickExpand();
			cleanupSelectionCopy?.();
			cleanupSelectionCopy = installSelectionCopy();
			setSelectionCopyMode(config.selection.copy);
			setSelectionTrimPadding(config.selection.trimPadding);
			setSelectionTabWidth(config.selection.tabWidth);
			const sessionThought = resolveSessionThought(config);
			applyTurnCollapseConfig(config, sessionThought);
			setThoughtPreference(sessionThought);
			syncThoughtMirror(config.turnCollapse.mode, sessionThought);
			setTurnCollapseTheme(ctx.ui.theme);
			setThinkingDurations(undefined); // per-session; fed at agent_settled
			cleanupTurnCollapse?.();
			cleanupTurnCollapse = installTurnCollapse();
			// Fresh installs: default pi to collapsed thinking so ✻ labels (and
			// click-to-expand in the fullscreen TUI) work everywhere. Existing
			// choices (ctrl+t) are left untouched.
			if (ensureHideThinkingDefault() === "written") {
				ctx.ui.notify(
					config.settingsLanguage === "zh"
						? "已默认折叠思考块（✻ 标签，全屏模式下可点击展开；ctrl+t 切换显示）"
						: "Thinking blocks now collapsed by default (✻ labels, click to expand in fullscreen; ctrl+t toggles)",
					"info",
				);
			}
		}

		// Resume: seed the session-average speed from persisted run telemetry
		// so the footer's speed segment survives restarts (all other footer
		// stats already recompute from the session file).
		if (config.enabled && config.telemetry.enabled && config.telemetry.persist) {
			const totals = sumSessionTelemetry(ctx.sessionManager.getBranch());
			if (totals) {
				turnTelemetry.seedSessionTotals(totals.outputTokens, totals.generationMs);
				state.outputTps = turnTelemetry.getSessionTps();
			}
		}
		applyUi(ctx);
		setThinkingLabel(ctx, "✻ Thought…");

		refreshInteractiveState(ctx, true);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		sessionLifecycle.shutdown();
		stopWorkingTimer();
		stopWorkingLabel();
		if (active) {
			uninstallUi(ctx);
		}
		lastCtx = undefined;
	});

	pi.on("agent_start", (event, ctx) => {
		turnTelemetry.handle(event);
		setAgentActive(true);
		// Drop the previous run's per-message durations while streaming —
		// ordinals no longer line up until the new run settles.
		setThinkingDurations(undefined);
		if (!sessionLifecycle.isCurrent()) return;
		state.workingSince = Date.now();
		state.lastDoneIn = undefined;
		startWorkingTimer();
		if (config.workingStatus !== "border") updateWorkingLabel();
		syncWorkingLineVisibility();
	});

	pi.on("agent_end", (_event, _ctx) => {
		if (!sessionLifecycle.isCurrent()) return;
		stopWorkingTimer();
		stopWorkingLabel();
		if (state.workingSince !== undefined) {
			state.lastDoneIn = Date.now() - state.workingSince;
			state.workingSince = undefined;
		}
		syncWorkingLineVisibility();
		requestFooterRender?.();
	});

	pi.on("tool_execution_end", (event) => {
		turnTelemetry.handle(event as never);
	});

	pi.on("turn_start", (event) => {
		turnTelemetry.handle(event);
		syncWorkingLineVisibility();
	});

	pi.on("message_start", (event) => {
		turnTelemetry.handle(event);
	});

	pi.on("message_update", (event) => {
		turnTelemetry.handle(event);
	});

	pi.on("tool_execution_start", (event) => {
		turnTelemetry.handle(event);
		// A nested call (codemode script internals) has no transcript row, so it is not a tool the per-tool settings can address either.
		if (turnTelemetry.isNestedToolCall(event)) return;
		if (typeof event.toolName === "string") observeToolName(event.toolName);
	});

	pi.on("turn_end", (event) => {
		turnTelemetry.handle(event);
	});

	pi.on("agent_settled", (event, ctx) => {
		const telemetry = turnTelemetry.handle(event);
		setAgentActive(false); // flushes the last held retry error, if any
		setThinkingDurations(turnTelemetry.getLastRunThinkingDurations());
		state.lastTurnSummary = turnTelemetry.getLastTurnSummary();
		requestFooterRender?.();
		if (telemetry && config.enabled && config.telemetry.enabled) {
			if (config.telemetry.persist) {
				// The entry itself renders as a transcript line (entry renderer above),
				// in place for both live runs and resume — no notify duplication.
				persistTurnTelemetry(pi, ctx.sessionManager, telemetry);
			} else if (isTuiContext(ctx)) {
				// transient fallback: without the entry there is nothing to restore,
				// so keep the one-shot status line for the live session only
				const message = formatTurnTelemetry(telemetry, ctx.ui.theme, config.telemetry, config.icons.mode);
				if (message) ctx.ui.notify(message, "info");
			}
		}
	});

	pi.on("model_select", (_event, ctx) => {
		refreshInteractiveState(ctx);
	});

	pi.on("thinking_level_select", (_event, ctx) => {
		refreshInteractiveState(ctx);
	});

	pi.on("message_end", (event, ctx) => {
		turnTelemetry.handle(event);
		state.outputTps = turnTelemetry.getSessionTps() ?? state.outputTps;
		if (!sessionLifecycle.isCurrent()) return;
		invalidateUsageCache();
		refreshInteractiveState(ctx);
	});

	pi.on("tool_execution_end", (_event, ctx) => {
		// Agent-side git/bash runs are exactly when repo state moves; refresh
		// the footer's git segment instead of waiting for a branch-switch event.
		refreshInteractiveState(ctx, true);
	});

	pi.on("session_compact", (_event, ctx) => {
		if (!sessionLifecycle.isCurrent()) return;
		invalidateUsageCache();
		refreshInteractiveState(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		if (!sessionLifecycle.isCurrent()) return;
		invalidateUsageCache();
		refreshInteractiveState(ctx);
	});

	registerSettingsCommand(pi, {
		getConfig: () => config,
		onConfigChanged: (newConfig) => {
			const cursorStyleChanged = config.cursorStyle !== newConfig.cursorStyle;
			const workingStatusChanged = config.workingStatus !== newConfig.workingStatus;
			const wheelScrollLinesChanged = config.fullscreen.wheelScrollLines !== newConfig.fullscreen.wheelScrollLines;
			const footerStyleChanged = config.footerStyle !== newConfig.footerStyle;
			const turnCollapseChanged = config.turnCollapse !== newConfig.turnCollapse;
			saveConfig(newConfig);
			config = newConfig;
			if (turnCollapseChanged) {
				applyTurnCollapseConfig(newConfig);
				setThoughtPreference(newConfig.turnCollapse.thought);
				syncThoughtMirror(newConfig.turnCollapse.mode, newConfig.turnCollapse.thought);
			}
			if (config.selection.copy !== newConfig.selection.copy) {
				setSelectionCopyMode(newConfig.selection.copy);
			}
			if (config.selection.trimPadding !== newConfig.selection.trimPadding) {
				setSelectionTrimPadding(newConfig.selection.trimPadding);
			}
			if (config.selection.tabWidth !== newConfig.selection.tabWidth) {
				setSelectionTabWidth(newConfig.selection.tabWidth);
			}
			if (cursorStyleChanged && active && editor) {
				editor.setCursorStyle(newConfig.cursorStyle);
			}
			if (workingStatusChanged && active) {
				applyWorkingStatusMode();
				syncWorkingLineVisibility();
			}
			if (wheelScrollLinesChanged && active && editor) {
				editor.setWheelScrollLines(newConfig.fullscreen.wheelScrollLines);
			}
			if (lastCtx) {
				pendingUiChange = getPendingUiChange(newConfig.enabled, active);
				if (!pendingUiChange && footerStyleChanged && active) {
					pendingUiChange = "reinstall";
				}
			}
			const gitNeeded =
				newConfig.footerStyle === "hud"
					? newConfig.hud.git
					: newConfig.footerSegments.gitBranch || newConfig.footerSegments.gitStatus || newConfig.footerSegments.gitCommit;
			if (lastCtx && gitNeeded) {
				void scheduleGitRefresh(lastCtx);
			} else {
				state.git = emptyGitStatus();
			}
			requestFooterRender?.();
		},
		onOverlayClosed: () => {
			if (!lastCtx || pendingUiChange === undefined) return;
			const change = pendingUiChange;
			pendingUiChange = undefined;
			if (!config.enabled || change === "uninstall") {
				uninstallUi(lastCtx);
			} else {
				if (change === "reinstall") uninstallUi(lastCtx);
				applyUi(lastCtx);
			}
		},
	});
}

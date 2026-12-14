import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
	Box,
	Input,
	Key,
	matchesKey,
	SelectList,
	type SelectItem,
	type TUI,
	Text,
} from "@earendil-works/pi-tui";
import type { CursorStyle, FooterStyle, HudConfig, IconMode, OpenTuiConfig, SelectionCopyMode, SettingsLanguage, StylePreset } from "./config.ts";
import { applyStylePreset, BUILTIN_TOOLS, COLLAPSE_MODES, COLLAPSE_STYLES, COST_DISPLAY_MODES, deriveStylePreset, HUD_STAT_STYLES, parseSelectionTabWidth, SELECTION_COPY_MODES, TOKEN_DISPLAY_MODES, TOOL_OVERRIDES, WORKING_INPUT_MODES, WORKING_STATUS_MODES } from "./config.ts";
import {
	DEFAULT_FULLSCREEN_WHEEL_SCROLL_LINES,
	hasNativeFullscreenWheelScroll,
	normalizeFullscreenWheelScrollLines,
} from "./fullscreen-scroll.ts";

interface SettingItem {
	id: string;
	label: string;
	currentValue: string;
}

type Tab = "features" | "icons" | "collapse" | "segments" | "telemetry" | "working";

const TABS: Tab[] = ["features", "icons", "collapse", "segments", "telemetry", "working"];

const COPY = {
	en: {
		title: "Asterisk TUI Settings",
		tabs: { features: "General", icons: "Appearance", collapse: "Collapse", segments: "Footer", telemetry: "Telemetry", working: "Working" },
		hint: "Tab/Shift+Tab/←/→: tabs · ↑/↓: move · Enter/Space: change · Enter on wheel speed: type 1-10 · Esc/q: close",
		labels: {
			enabled: "Enabled",
			language: "Language",
			wheelScrollLines: "Mouse wheel speed",
			cursorStyle: "Cursor style",
			selectionCopy: "Selection copy",
			selectionTabWidth: "Tab width (raw copy)",
			selectionTrimPadding: "Trim selection margins",
			iconMode: "Icon mode",
			cwd: "CWD",
		hostname: "Hostname",
		capitalizeProviderName: "Provider capitalization",
		inlineFooter: "Inline footer",
		workingMode: "Display mode",
		workingLineElapsed: "Working line · elapsed",
		workingLineSpeed: "Working line · speed",
		workingLineInput: "Working line · input tokens",
		workingLineOutput: "Working line · output tokens",
		workingLineCacheHit: "Working line · cache hit",
		workingLineCost: "Working line · cost",
		workingLineTools: "Working line · tool count",
		workingBorderElapsed: "Border · elapsed",
		workingBorderSpeed: "Border · speed",
		workingBorderOutput: "Border · output tokens",
		workingBorderInput: "Border · input tokens",
		workingBorderCacheHit: "Border · cache hit",
		workingBorderCost: "Border · cost",
		workingBorderTools: "Border · tool count",
			sessionName: "Session name",
			gitBranch: "Git branch",
			gitStatus: "Git status",
			gitCommit: "Git commit (detached)",

			context: "Context bar",
			tokens: "Tokens",
			cost: "Cost",
			extensionStatuses: "Extension status line",
			collapseMode: "Transcript compression",
			collapseStyle: "Compressed line spacing",
			retryErrors: "Fold retry errors",
			thought: "Thinking blocks (✻)",
			liveThinking: "Live thinking while streaming",
			liveTools: "Live tool output while running",
			otherTools: "Other tools",
			footerStyle: "Footer style",
			stylePreset: "Style preset",
			hudModel: "Model",
			hudModelContextWindow: "Model · context window",
			hudModelThinking: "Model · thinking level",
			hudGit: "Git segment",
			hudGitDir: "Git · directory",
			hudGitBranch: "Git · branch",
			hudGitDiffTotals: "Git · [+a -d] totals",
			hudSessionName: "Session name",
			hudHostname: "Hostname",
			hudTime: "Working time",
			hudCost: "Cost",
			hudOutputSpeed: "Output speed",
			hudContextBar: "Context bar",
			hudContextPercent: "Context · percent",
			hudContextTokens: "Context · tokens",
			hudRuntime: "Runtime",
			hudTokens: "Tokens",
			hudStatStyle: "Stat style",
			hudTokenBreakdown: "Tokens · cache read",
			hudCacheHit: "Tokens · cache hit rate",
			hudTools: "Tool usage",
			hudToolsRunning: "Tools · running",
			hudToolsMax: "Tools · max visible",
			hudFiles: "File diffs",
			hudFilesUntracked: "Files · untracked count",
			hudFilesMax: "Files · max visible",
			hudEnvironment: "Environment line",
			hudMemory: "Memory usage",
			hudCompactions: "Compactions count",
			hudDailyCost: "Daily cost",
			hudPiVersion: "Pi version",
			totalDuration: "Total duration",
			toolCallCount: "Tool calls",
			tokenCounts: "Token counts",
			stallDetails: "Stall details",
			costRate: "Cost",
			telemetryPersist: "Persistence",
		},
		values: {
			on: "On",
			off: "Off",
			languages: { en: "English", zh: "简体中文" },
			wheelLines: (count: number) => `${count} ${count === 1 ? "line" : "lines"} / notch`,
			wheelNative: "pi ≥0.99 · use /settings → fullscreenWheelScrollLines",
			wheelPrompt: (count: number) => `Wheel scroll lines per notch, 1-10 (current: ${count}). Enter: apply · Esc: cancel`,
			cursorStyles: { block: "Block", bar: "Bar", underline: "Underline" },
			selectionCopyModes: { plain: "Visual content", unwrapped: "Logical content", raw: "Source content" },
			tabWidth: (n: number) => (n === 3 ? "3 (as rendered)" : `${n} spaces`),
			tabWidthTab: "Keep tabs",
			tabWidthPrompt: "Tab width for source-content copies, 2-8 or tab (current: 3). Enter: apply · Esc: cancel",
			trimPaddingHint: "Highlight and visual copy skip padded margins",
			footerStyles: { hud: "HUD", classic: "Classic" },
			stylePresets: { hud: "HUD", classic: "Classic", custom: "Custom" },
			tokenModes: { off: "Off", verbose: "Full (labels + cache detail)", compact: "Compact (icon shorthand)" },
			statStyles: { icon: "Icons only", "icon+text": "Icons + text", text: "Text only" },
			workingModes: { line: "Working line only", border: "Border only", both: "Working line + border" },
			inputModes: { off: "Off", total: "Total", cache: "Total + cache" },
			costModes: { off: "Off", cost: "Cost", "cost+rate": "Cost + rate" },
			collapseModes: { native: "Native", single: "One per tool", "group-same": "Group same type", "group-all": "Group all" },
			collapseStyles: { compact: "Compact", classic: "Classic" },
			toolOverrides: { default: "Default", single: "One line", "group-same": "Group same type", expand: "Native box" },
			thoughtStates: { default: "Default", single: "One label per message", "group-same": "Grouped Thought line", expand: "Inline (pi native)" },
			toolLabel: (name: string) => `Tool · ${name}`,
			count: (n: number) => `${n}`,
			countPrompt: (label: string, current: number) => `${label}, 1-10 (current: ${current}). Enter: apply · Esc: cancel`,
			icons: { auto: "Auto", nerd: "Nerd", ascii: "ASCII" },
		},
	},
	zh: {
		title: "Asterisk TUI 设置",
		tabs: { features: "常规", icons: "外观", collapse: "压缩", segments: "Footer", telemetry: "遥测", working: "工作状态" },
		hint: "Tab/Shift+Tab/←/→：切页 · ↑/↓：移动 · Enter/Space：更改 · 滚轮速度项 Enter 输入 1-10 · Esc/q：关闭",
		labels: {
			enabled: "启用",
			language: "语言",
			wheelScrollLines: "鼠标滚轮速度",
			cursorStyle: "光标样式",
			selectionCopy: "选区复制",
			selectionTabWidth: "Tab 宽度（原始内容）",
			selectionTrimPadding: "选区边距裁剪",
			iconMode: "图标模式",
			cwd: "当前目录",
		hostname: "主机名",
		capitalizeProviderName: "Provider 大小写",
		inlineFooter: "内嵌底栏",
		workingMode: "显示模式",
		workingLineElapsed: "Working 行 · 时长",
		workingLineSpeed: "Working 行 · 输出速度",
		workingLineInput: "Working 行 · 输入 token",
		workingLineOutput: "Working 行 · 输出 token",
		workingLineCacheHit: "Working 行 · 缓存命中",
		workingLineCost: "Working 行 · 费用",
		workingLineTools: "Working 行 · 工具计数",
		workingBorderElapsed: "边框 · 时长",
		workingBorderSpeed: "边框 · 输出速度",
		workingBorderOutput: "边框 · 输出 token",
		workingBorderInput: "边框 · 输入 token",
		workingBorderCacheHit: "边框 · 缓存命中",
		workingBorderCost: "边框 · 费用",
		workingBorderTools: "边框 · 工具计数",
			sessionName: "会话名",
			gitBranch: "Git 分支",
			gitStatus: "Git 状态",
			gitCommit: "Git 提交（分离 HEAD）",

			context: "上下文栏",
			tokens: "Token",
			cost: "费用",
			extensionStatuses: "扩展状态行",
			collapseMode: "转录压缩",
			collapseStyle: "压缩行间隔",
			retryErrors: "折叠重试错误",
			thought: "思考块显示（✻）",
			liveThinking: "流式显示思考内容",
			liveTools: "运行中显示工具输出",
			otherTools: "其他工具",
			footerStyle: "Footer 样式",
			stylePreset: "风格预设",
			hudModel: "模型",
			hudModelContextWindow: "模型 · 上下文窗口",
			hudModelThinking: "模型 · 思考档位",
			hudGit: "Git 段",
			hudGitDir: "Git · 目录名",
			hudGitBranch: "Git · 分支",
			hudGitDiffTotals: "Git · [+a -d] 统计",
			hudSessionName: "会话名",
			hudHostname: "主机名",
			hudTime: "工作时长",
			hudCost: "费用",
			hudOutputSpeed: "输出速度",
			hudContextBar: "上下文进度条",
			hudContextPercent: "上下文 · 百分比",
			hudContextTokens: "上下文 · Token 数",
			hudRuntime: "运行时",
			hudTokens: "Token 统计",
			hudStatStyle: "统计样式",
			hudTokenBreakdown: "Token · 缓存读",
			hudCacheHit: "Token · 缓存命中率",
			hudTools: "工具调用",
			hudToolsRunning: "工具 · 执行中",
			hudToolsMax: "工具 · 最多显示",
			hudFiles: "文件增删",
			hudFilesUntracked: "文件 · 未跟踪数",
			hudFilesMax: "文件 · 最多显示",
			hudEnvironment: "环境行",
			hudMemory: "内存占用",
			hudCompactions: "压缩次数",
			hudDailyCost: "今日费用",
			hudPiVersion: "Pi 版本",
			totalDuration: "总耗时",
			toolCallCount: "工具调用",
			tokenCounts: "Token 数量",
			stallDetails: "停顿详情",
			costRate: "费用",
			telemetryPersist: "持久化",
		},
		values: {
			on: "开启",
			off: "关闭",
			languages: { en: "English", zh: "简体中文" },
			wheelLines: (count: number) => `每格 ${count} 行`,
			wheelNative: "pi ≥0.99 原生接管 · 请用 /settings 的滚轮速度项",
			wheelPrompt: (count: number) => `滚轮每格滚动行数（当前 ${count}，范围 1-10），输入后 Enter 应用 · Esc 取消`,
			cursorStyles: { block: "块", bar: "竖线", underline: "下划线" },
			selectionCopyModes: { plain: "按视觉内容复制", unwrapped: "按逻辑内容复制", raw: "按原始内容复制" },
			tabWidth: (n: number) => (n === 3 ? "3（与渲染一致）" : `${n} 空格`),
			tabWidthTab: "保留制表符",
			tabWidthPrompt: "原始内容复制的 Tab 宽度，2-8 或 tab（当前 3）。输入后 Enter 应用 · Esc 取消",
			trimPaddingHint: "高亮与视觉内容复制不覆盖补齐空白（前后不多出空格）",
			footerStyles: { hud: "HUD 风格", classic: "经典风格" },
			stylePresets: { hud: "HUD 风格", classic: "经典风格", custom: "自定义" },
			tokenModes: { off: "关闭", verbose: "完整（文字标签＋缓存明细）", compact: "紧凑（图标速记，语言无关）" },
			statStyles: { icon: "纯图标", "icon+text": "图标+文字", text: "纯文字" },
			workingModes: { line: "单 Working 行", border: "单边框信息", both: "Working 行+边框信息" },
			inputModes: { off: "关闭", total: "总数", cache: "总数+缓存" },
			costModes: { off: "关闭", cost: "花费", "cost+rate": "花费+平均费率" },
			collapseModes: { native: "原生", single: "每工具单行", "group-same": "同类归纳", "group-all": "整段归纳" },
			collapseStyles: { compact: "紧凑", classic: "经典" },
			toolOverrides: { default: "默认", single: "单行", "group-same": "同类归纳", expand: "原生" },
			thoughtStates: { default: "默认", single: "每条一行标签", "group-same": "归纳 Thought 行", expand: "内联展开（pi 原生）" },
			toolLabel: (name: string) => `工具 · ${name}`,
			count: (n: number) => `${n}`,
			countPrompt: (label: string, current: number) => `${label}（当前 ${current}，范围 1-10），输入后 Enter 应用 · Esc 取消`,
			icons: { auto: "自动", nerd: "Nerd", ascii: "ASCII" },
		},
	},
} as const;

type SettingsCopy = (typeof COPY)[SettingsLanguage];

function toggleSetting(config: OpenTuiConfig, key: keyof OpenTuiConfig["footerSegments"]): OpenTuiConfig {
	return {
		...config,
		footerSegments: {
			...config.footerSegments,
			[key]: !config.footerSegments[key],
		},
	};
}

function setHudNumber(
	config: OpenTuiConfig,
	key: "toolsMax" | "filesMax",
	raw: string,
): OpenTuiConfig | undefined {
	if (!/^\d+$/.test(raw)) return undefined;
	const parsed = Number(raw);
	if (parsed < 1) return undefined;
	return {
		...config,
		hud: { ...config.hud, [key]: Math.min(10, Math.floor(parsed)) },
	};
}

function cycleFooterStyle(config: OpenTuiConfig): OpenTuiConfig {
	const order: FooterStyle[] = ["hud", "classic"];
	const currentIdx = order.indexOf(config.footerStyle);
	const next = order[(currentIdx + 1) % order.length]!;
	return { ...config, footerStyle: next };
}

/** Cycles the HUD token-stats presentation: off → verbose → compact → off. */
function cycleTokenMode(config: OpenTuiConfig): OpenTuiConfig {
	const idx = TOKEN_DISPLAY_MODES.indexOf(config.hud.tokens);
	const next = TOKEN_DISPLAY_MODES[(idx + 1) % TOKEN_DISPLAY_MODES.length]!;
	return { ...config, hud: { ...config.hud, tokens: next } };
}

/** Cycles the HUD stat-segment style: icon → icon+text → text → icon. */
/** Cycles a cost display: off → cost → cost+rate → off. */
function cycleCostMode(
	config: OpenTuiConfig,
	target: "telemetry" | "hud" | "segments" | "workingLine" | "workingBorder",
): OpenTuiConfig {
	const current = target === "telemetry" ? config.telemetry.cost
		: target === "hud" ? config.hud.cost
		: target === "segments" ? config.footerSegments.cost
		: config[target].cost;
	const idx = COST_DISPLAY_MODES.indexOf(current);
	const next = COST_DISPLAY_MODES[(idx + 1) % COST_DISPLAY_MODES.length]!;
	if (target === "telemetry") return { ...config, telemetry: { ...config.telemetry, cost: next } };
	if (target === "hud") return { ...config, hud: { ...config.hud, cost: next } };
	if (target === "segments") return { ...config, footerSegments: { ...config.footerSegments, cost: next } };
	return { ...config, [target]: { ...config[target], cost: next } };
}

/** Cycles the working-status mode: line → border → both → line. */
function cycleWorkingStatus(config: OpenTuiConfig): OpenTuiConfig {
	const idx = WORKING_STATUS_MODES.indexOf(config.workingStatus);
	const next = WORKING_STATUS_MODES[(idx + 1) % WORKING_STATUS_MODES.length]!;
	return { ...config, workingStatus: next };
}

function buildWorkingItems(config: OpenTuiConfig, copy: SettingsCopy): SettingItem[] {
	const flag = (value: boolean) => value ? copy.values.on : copy.values.off;
	const items: SettingItem[] = [
		{ id: "mode", label: copy.labels.workingMode, currentValue: copy.values.workingModes[config.workingStatus] },
	];
	// content options appear only for the surfaces the mode actually shows
	if (config.workingStatus !== "border") {
		const line = config.workingLine;
		items.push(
			{ id: "line.elapsed", label: copy.labels.workingLineElapsed, currentValue: flag(line.elapsed) },
			{ id: "line.speed", label: copy.labels.workingLineSpeed, currentValue: flag(line.speed) },
			{ id: "line.input", label: copy.labels.workingLineInput, currentValue: copy.values.inputModes[line.input] },
			{ id: "line.output", label: copy.labels.workingLineOutput, currentValue: flag(line.output) },
			{ id: "line.cacheHit", label: copy.labels.workingLineCacheHit, currentValue: flag(line.cacheHit) },
			{ id: "line.tools", label: copy.labels.workingLineTools, currentValue: flag(line.tools) },
			{ id: "line.cost", label: copy.labels.workingLineCost, currentValue: copy.values.costModes[line.cost] },
		);
	}
	if (config.workingStatus !== "line") {
		const border = config.workingBorder;
		items.push(
			{ id: "border.elapsed", label: copy.labels.workingBorderElapsed, currentValue: flag(border.elapsed) },
			{ id: "border.speed", label: copy.labels.workingBorderSpeed, currentValue: flag(border.speed) },
			{ id: "border.input", label: copy.labels.workingBorderInput, currentValue: copy.values.inputModes[border.input] },
			{ id: "border.output", label: copy.labels.workingBorderOutput, currentValue: flag(border.output) },
			{ id: "border.cacheHit", label: copy.labels.workingBorderCacheHit, currentValue: flag(border.cacheHit) },
			{ id: "border.tools", label: copy.labels.workingBorderTools, currentValue: flag(border.tools) },
			{ id: "border.cost", label: copy.labels.workingBorderCost, currentValue: copy.values.costModes[border.cost] },
		);
	}
	return items;
}

function cycleStatStyle(config: OpenTuiConfig): OpenTuiConfig {
	const idx = HUD_STAT_STYLES.indexOf(config.hud.statStyle);
	const next = HUD_STAT_STYLES[(idx + 1) % HUD_STAT_STYLES.length]!;
	return { ...config, hud: { ...config.hud, statStyle: next } };
}

function cycleIconMode(config: OpenTuiConfig): OpenTuiConfig {
	const order: IconMode[] = ["auto", "nerd", "ascii"];
	const currentIdx = order.indexOf(config.icons.mode);
	const next = order[(currentIdx + 1) % order.length]!;
	return { ...config, icons: { mode: next, autoHintShown: config.icons.autoHintShown } };
}

function toggleEnabled(config: OpenTuiConfig): OpenTuiConfig {
	return { ...config, enabled: !config.enabled };
}

function toggleLanguage(config: OpenTuiConfig): OpenTuiConfig {
	return { ...config, settingsLanguage: config.settingsLanguage === "en" ? "zh" : "en" };
}

function cycleCursorStyle(config: OpenTuiConfig): OpenTuiConfig {
	const order: CursorStyle[] = ["block", "bar", "underline"];
	const currentIdx = order.indexOf(config.cursorStyle);
	const next = order[(currentIdx + 1) % order.length]!;
	return { ...config, cursorStyle: next };
}

/** Cycles the selection-copy mode: plain → unwrapped → raw → plain. */
export function cycleSelectionCopy(config: OpenTuiConfig): OpenTuiConfig {
	const idx = SELECTION_COPY_MODES.indexOf(config.selection.copy);
	const next = SELECTION_COPY_MODES[(idx + 1) % SELECTION_COPY_MODES.length]! as SelectionCopyMode;
	return { ...config, selection: { ...config.selection, copy: next } };
}

/** Toggles selection margin trimming (highlight + plain copy). */
export function toggleSelectionTrimPadding(config: OpenTuiConfig): OpenTuiConfig {
	return { ...config, selection: { ...config.selection, trimPadding: !config.selection.trimPadding } };
}

/** Applies panel input (2–8 or "tab") as the raw-copy tab width. */
export function setSelectionTabWidthInput(config: OpenTuiConfig, raw: string): OpenTuiConfig | undefined {
	const parsed = parseSelectionTabWidth(raw);
	if (parsed === undefined) return undefined;
	return { ...config, selection: { ...config.selection, tabWidth: parsed } };
}

function setWheelScrollLines(config: OpenTuiConfig, raw: string): OpenTuiConfig | undefined {
	if (!/^\d+$/.test(raw)) return undefined;
	const parsed = Number(raw);
	const bounded = Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
	return {
		...config,
		fullscreen: {
			...config.fullscreen,
			wheelScrollLines: normalizeFullscreenWheelScrollLines(bounded, DEFAULT_FULLSCREEN_WHEEL_SCROLL_LINES),
		},
	};
}

function toggleTelemetry(config: OpenTuiConfig, key: keyof OpenTuiConfig["telemetry"]): OpenTuiConfig {
	return {
		...config,
		telemetry: { ...config.telemetry, [key]: !config.telemetry[key] },
	};
}

function cycleCollapseMode(config: OpenTuiConfig): OpenTuiConfig {
	const idx = COLLAPSE_MODES.indexOf(config.turnCollapse.mode);
	const next = COLLAPSE_MODES[(idx + 1) % COLLAPSE_MODES.length]!;
	return { ...config, turnCollapse: { ...config.turnCollapse, mode: next } };
}

function cycleCollapseStyle(config: OpenTuiConfig): OpenTuiConfig {
	const idx = COLLAPSE_STYLES.indexOf(config.turnCollapse.style);
	const next = COLLAPSE_STYLES[(idx + 1) % COLLAPSE_STYLES.length]!;
	return { ...config, turnCollapse: { ...config.turnCollapse, style: next } };
}

function toggleRetryErrors(config: OpenTuiConfig): OpenTuiConfig {
	return { ...config, turnCollapse: { ...config.turnCollapse, retryErrors: !config.turnCollapse.retryErrors } };
}

/** Live-view toggles: streaming thinking content / running tool output. */
function toggleLiveOption(config: OpenTuiConfig, key: "liveThinking" | "liveTools"): OpenTuiConfig {
	return { ...config, turnCollapse: { ...config.turnCollapse, [key]: !config.turnCollapse[key] } };
}

/** Cycles a per-tool override; "default" is stored by omitting the key. */
function cycleToolOverride(config: OpenTuiConfig, tool: string): OpenTuiConfig {
	const current = config.turnCollapse.tools[tool] ?? "default";
	const idx = TOOL_OVERRIDES.indexOf(current);
	const next = TOOL_OVERRIDES[(idx + 1) % TOOL_OVERRIDES.length]!;
	const tools = { ...config.turnCollapse.tools };
	if (next === "default") delete tools[tool];
	else tools[tool] = next;
	return { ...config, turnCollapse: { ...config.turnCollapse, tools } };
}

function cycleThoughtOverride(config: OpenTuiConfig): OpenTuiConfig {
	const idx = TOOL_OVERRIDES.indexOf(config.turnCollapse.thought);
	const next = TOOL_OVERRIDES[(idx + 1) % TOOL_OVERRIDES.length]!;
	return { ...config, turnCollapse: { ...config.turnCollapse, thought: next } };
}

function buildFeaturesItems(config: OpenTuiConfig, copy: SettingsCopy): SettingItem[] {
	return [
		{ id: "enabled", label: copy.labels.enabled, currentValue: config.enabled ? copy.values.on : copy.values.off },
		{ id: "settingsLanguage", label: copy.labels.language, currentValue: copy.values.languages[config.settingsLanguage] },
		{
			id: "wheelScrollLines",
			label: copy.labels.wheelScrollLines,
			currentValue: hasNativeFullscreenWheelScroll()
				? copy.values.wheelNative
				: copy.values.wheelLines(config.fullscreen.wheelScrollLines),
		},
		{ id: "selectionCopy", label: copy.labels.selectionCopy, currentValue: copy.values.selectionCopyModes[config.selection.copy] },
		{
			id: "selectionTabWidth",
			label: copy.labels.selectionTabWidth,
			currentValue:
				config.selection.tabWidth === "tab"
					? copy.values.tabWidthTab
					: copy.values.tabWidth(config.selection.tabWidth),
		},
		{
			id: "selectionTrimPadding",
			label: copy.labels.selectionTrimPadding,
			currentValue: config.selection.trimPadding ? copy.values.on : copy.values.off,
		},
	];
}

function buildIconsItems(config: OpenTuiConfig, copy: SettingsCopy): SettingItem[] {
	return [
		{ id: "mode", label: copy.labels.iconMode, currentValue: copy.values.icons[config.icons.mode] },
		{ id: "cursorStyle", label: copy.labels.cursorStyle, currentValue: copy.values.cursorStyles[config.cursorStyle] },
		{ id: "stylePreset", label: copy.labels.stylePreset, currentValue: copy.values.stylePresets[deriveStylePreset(config)] },
	];
}

function toggleHud(config: OpenTuiConfig, key: keyof HudConfig): OpenTuiConfig {
	return {
		...config,
		hud: {
			...config.hud,
			[key]: !config.hud[key],
		},
	};
}

const HUD_TOGGLE_ITEMS: Array<{ id: string; key: keyof HudConfig; label: string }> = [
	{ id: "model", key: "model", label: "hudModel" },
	{ id: "modelContextWindow", key: "modelContextWindow", label: "hudModelContextWindow" },
	{ id: "modelThinking", key: "modelThinking", label: "hudModelThinking" },
	{ id: "git", key: "git", label: "hudGit" },
	{ id: "gitDir", key: "gitDir", label: "hudGitDir" },
	{ id: "gitBranch", key: "gitBranch", label: "hudGitBranch" },
	{ id: "gitDiffTotals", key: "gitDiffTotals", label: "hudGitDiffTotals" },
	{ id: "sessionName", key: "sessionName", label: "hudSessionName" },
	{ id: "hostname", key: "hostname", label: "hudHostname" },
	{ id: "time", key: "time", label: "hudTime" },
	{ id: "outputSpeed", key: "outputSpeed", label: "hudOutputSpeed" },
	{ id: "contextBar", key: "contextBar", label: "hudContextBar" },
	{ id: "contextPercent", key: "contextPercent", label: "hudContextPercent" },
	{ id: "contextTokens", key: "contextTokens", label: "hudContextTokens" },

	// tokens is a tri-state (off/verbose/compact), handled separately
	{ id: "tokenBreakdown", key: "tokenBreakdown", label: "hudTokenBreakdown" },
	{ id: "cacheHit", key: "cacheHit", label: "hudCacheHit" },
	{ id: "tools", key: "tools", label: "hudTools" },
	{ id: "toolsRunning", key: "toolsRunning", label: "hudToolsRunning" },
	{ id: "files", key: "files", label: "hudFiles" },
	{ id: "filesUntracked", key: "filesUntracked", label: "hudFilesUntracked" },
	{ id: "extensionStatuses", key: "extensionStatuses", label: "extensionStatuses" },
	{ id: "environment", key: "environment", label: "hudEnvironment" },
	{ id: "memory", key: "memory", label: "hudMemory" },
	{ id: "compactions", key: "compactions", label: "hudCompactions" },
	{ id: "dailyCost", key: "dailyCost", label: "hudDailyCost" },
	{ id: "piVersion", key: "piVersion", label: "hudPiVersion" },
];

function buildSegmentsItems(config: OpenTuiConfig, copy: SettingsCopy): SettingItem[] {
	const flag = (value: boolean) => value ? copy.values.on : copy.values.off;
	const styleItem: SettingItem = {
		id: "footerStyle",
		label: copy.labels.footerStyle,
		currentValue: copy.values.footerStyles[config.footerStyle],
	};
	if (config.footerStyle === "classic") {
		const segs = config.footerSegments;
		return [
			styleItem,
			{ id: "cwd", label: copy.labels.cwd, currentValue: flag(segs.cwd) },
			{ id: "hostname", label: copy.labels.hostname, currentValue: flag(segs.hostname) },
			{ id: "sessionName", label: copy.labels.sessionName, currentValue: flag(segs.sessionName) },
			{ id: "gitBranch", label: copy.labels.gitBranch, currentValue: flag(segs.gitBranch) },
			{ id: "gitStatus", label: copy.labels.gitStatus, currentValue: flag(segs.gitStatus) },
			{ id: "gitCommit", label: copy.labels.gitCommit, currentValue: flag(segs.gitCommit) },

			{ id: "context", label: copy.labels.context, currentValue: flag(segs.context) },
			{ id: "tokens", label: copy.labels.tokens, currentValue: flag(segs.tokens) },
			{ id: "cost", label: copy.labels.cost, currentValue: copy.values.costModes[segs.cost] },
			{ id: "extensionStatuses", label: copy.labels.extensionStatuses, currentValue: flag(segs.extensionStatuses) },
			{ id: "capitalizeProviderName", label: copy.labels.capitalizeProviderName, currentValue: flag(segs.capitalizeProviderName) },
			{ id: "inlineFooter", label: copy.labels.inlineFooter, currentValue: flag(config.inlineFooter) },
		];
	}
	const hud = config.hud;
	const labels = copy.labels as Record<string, string>;
	const toggleItems: SettingItem[] = HUD_TOGGLE_ITEMS.map(({ id, key, label }) => ({
		id,
		label: labels[label],
		currentValue: flag(hud[key] as boolean),
	}));
	// cost is a tri-state (off / spend / spend+rate), handled separately like tokens
	const timeIdx = toggleItems.findIndex((item) => item.id === "time");
	toggleItems.splice(timeIdx + 1, 0, {
		id: "cost",
		label: labels.hudCost,
		currentValue: copy.values.costModes[hud.cost],
	});
	// token-stats presentation sits where it always did: right before the breakdown toggle
	const breakdownIdx = toggleItems.findIndex((item) => item.id === "tokenBreakdown");
	toggleItems.splice(breakdownIdx, 0, {
		id: "tokens",
		label: labels.hudTokens,
		currentValue: copy.values.tokenModes[hud.tokens],
	});
	return [
		styleItem,
		// the stat style shapes every HUD segment, so it leads the list —
		// one Enter away from the footer-style switcher
		{ id: "statStyle", label: labels.hudStatStyle, currentValue: copy.values.statStyles[hud.statStyle] },
		...toggleItems,
		{ id: "toolsMax", label: labels.hudToolsMax, currentValue: copy.values.count(hud.toolsMax) },
		{ id: "filesMax", label: labels.hudFilesMax, currentValue: copy.values.count(hud.filesMax) },
	];
}

function buildTelemetryItems(config: OpenTuiConfig, copy: SettingsCopy): SettingItem[] {
	const telemetry = config.telemetry;
	const flag = (value: boolean) => value ? copy.values.on : copy.values.off;
	return [
		{ id: "enabled", label: copy.labels.enabled, currentValue: flag(telemetry.enabled) },
		{ id: "tps", label: "TPS", currentValue: flag(telemetry.tps) },
		{ id: "ttft", label: "TTFT", currentValue: flag(telemetry.ttft) },
		{ id: "duration", label: copy.labels.totalDuration, currentValue: flag(telemetry.duration) },
		{ id: "tools", label: copy.labels.toolCallCount, currentValue: flag(telemetry.tools) },
		{ id: "tokens", label: copy.labels.tokenCounts, currentValue: flag(telemetry.tokens) },
		{ id: "stalls", label: copy.labels.stallDetails, currentValue: flag(telemetry.stalls) },
		{ id: "cost", label: copy.labels.costRate, currentValue: copy.values.costModes[telemetry.cost] },
		{ id: "persist", label: copy.labels.telemetryPersist, currentValue: flag(telemetry.persist) },
	];
}

function buildCollapseItems(config: OpenTuiConfig, copy: SettingsCopy): SettingItem[] {
	const flag = (value: boolean) => value ? copy.values.on : copy.values.off;
	const collapse = config.turnCollapse;
	const toolItem = (name: string, label: string): SettingItem => ({
		id: `tool:${name}`,
		label,
		currentValue: copy.values.toolOverrides[collapse.tools[name] ?? "default"],
	});
	const items: SettingItem[] = [
		{ id: "mode", label: copy.labels.collapseMode, currentValue: copy.values.collapseModes[collapse.mode] },
		{ id: "style", label: copy.labels.collapseStyle, currentValue: copy.values.collapseStyles[collapse.style] },
		{ id: "retryErrors", label: copy.labels.retryErrors, currentValue: flag(collapse.retryErrors) },
		{ id: "thought", label: copy.labels.thought, currentValue: copy.values.thoughtStates[collapse.thought] },
		{ id: "liveThinking", label: copy.labels.liveThinking, currentValue: flag(collapse.liveThinking) },
		{ id: "liveTools", label: copy.labels.liveTools, currentValue: flag(collapse.liveTools) },
	];
	for (const name of BUILTIN_TOOLS) {
		items.push(toolItem(name, copy.values.toolLabel(name)));
	}
	items.push(toolItem("*", copy.labels.otherTools));
	// Extension/MCP tools appear here only after they have been seen once.
	for (const name of collapse.seenTools) {
		items.push(toolItem(name, copy.values.toolLabel(name)));
	}
	return items;
}

function cycleStylePreset(config: OpenTuiConfig): OpenTuiConfig {
	// Custom is a derived state, not a cycle target — otherwise a classic
	// preset could never cycle back to HUD (custom apply is a no-op).
	// HUD → Classic → HUD; from Custom, reset to HUD.
	const current = deriveStylePreset(config);
	return applyStylePreset(config, current === "hud" ? "classic" : "hud");
}

function buildItems(tab: Tab, config: OpenTuiConfig): SettingItem[] {
	const copy = COPY[config.settingsLanguage];
	switch (tab) {
		case "features": return buildFeaturesItems(config, copy);
		case "icons": return buildIconsItems(config, copy);
		case "collapse": return buildCollapseItems(config, copy);
		case "segments": return buildSegmentsItems(config, copy);
		case "telemetry": return buildTelemetryItems(config, copy);
		case "working": return buildWorkingItems(config, copy);
	}
}

function handleSettingChange(
	tab: Tab,
	itemId: string,
	config: OpenTuiConfig,
): OpenTuiConfig {
	if (tab === "features") {
		if (itemId === "enabled") return toggleEnabled(config);
		if (itemId === "settingsLanguage") return toggleLanguage(config);
		if (itemId === "selectionCopy") return cycleSelectionCopy(config);
		if (itemId === "selectionTrimPadding") return toggleSelectionTrimPadding(config);
	}
	if (tab === "icons") {
		if (itemId === "mode") return cycleIconMode(config);
		if (itemId === "cursorStyle") return cycleCursorStyle(config);
		if (itemId === "stylePreset") return cycleStylePreset(config);
	}
	if (tab === "segments") {
		if (itemId === "toolsMax" || itemId === "filesMax") return config; // numeric, via input
		let next: OpenTuiConfig;
		if (itemId === "footerStyle") {
			next = cycleFooterStyle(config);
		} else if (itemId === "inlineFooter") {
			next = { ...config, inlineFooter: !config.inlineFooter };
		} else if (config.footerStyle === "hud" && itemId === "tokens") {
			next = cycleTokenMode(config); // tri-state, not a boolean toggle
		} else if (config.footerStyle === "hud" && itemId === "statStyle") {
			next = cycleStatStyle(config); // tri-state, not a boolean toggle
		} else if (itemId === "cost") {
			next = cycleCostMode(config, config.footerStyle === "hud" ? "hud" : "segments");
		} else if (config.footerStyle === "hud" && itemId in config.hud) {
			next = toggleHud(config, itemId as keyof HudConfig);
		} else {
			next = toggleSetting(config, itemId as keyof OpenTuiConfig["footerSegments"]);
		}
		// preset label always reflects the actual config
		return { ...next, stylePreset: deriveStylePreset(next) };
	}
	if (tab === "collapse") {
		if (itemId === "mode") return cycleCollapseMode(config);
		if (itemId === "style") return cycleCollapseStyle(config);
		if (itemId === "retryErrors") return toggleRetryErrors(config);
		if (itemId === "liveThinking" || itemId === "liveTools") return toggleLiveOption(config, itemId);
		if (itemId === "thought") return cycleThoughtOverride(config);
		if (itemId.startsWith("tool:")) return cycleToolOverride(config, itemId.slice("tool:".length));
		return config;
	}
	if (tab === "working") {
		if (itemId === "mode") return cycleWorkingStatus(config);
		if (itemId === "line.input" || itemId === "border.input") {
			const group = itemId === "line.input" ? "workingLine" : "workingBorder";
			const current = config[group].input;
			const idx = WORKING_INPUT_MODES.indexOf(current);
			const next = WORKING_INPUT_MODES[(idx + 1) % WORKING_INPUT_MODES.length]!;
			return { ...config, [group]: { ...config[group], input: next } };
		}
		if (itemId === "line.cost" || itemId === "border.cost") {
			return cycleCostMode(config, itemId === "line.cost" ? "workingLine" : "workingBorder");
		}
		if (itemId.startsWith("line.")) {
			const key = itemId.slice("line.".length) as keyof OpenTuiConfig["workingLine"];
			return { ...config, workingLine: { ...config.workingLine, [key]: !config.workingLine[key] } };
		}
		if (itemId.startsWith("border.")) {
			const key = itemId.slice("border.".length) as keyof OpenTuiConfig["workingBorder"];
			return { ...config, workingBorder: { ...config.workingBorder, [key]: !config.workingBorder[key] } };
		}
		return config;
	}
	if (tab === "telemetry") {
		if (itemId === "cost") return cycleCostMode(config, "telemetry");
		return toggleTelemetry(config, itemId as keyof OpenTuiConfig["telemetry"]);
	}
	return config;
}

interface SettingsUiHandle {
	render: (width: number) => string[];
	invalidate: () => void;
	handleInput: (data: string) => void;
}

class SettingsUi implements SettingsUiHandle {
	private tab: Tab = "features";
	private config: OpenTuiConfig;
	private selectList: SelectList;
	private readonly selectedItemByTab: Partial<Record<Tab, string>> = {};
	private readonly container: Box;
	private readonly theme: Theme;
	private readonly onChange: (config: OpenTuiConfig) => void;
	private readonly onClose: () => void;
	private cachedWidth: number | undefined;
	private cachedLines: string[] | undefined;
	private compact = false;
	private numberInput: { itemId: string; input: Input } | undefined;

	constructor(
		theme: Theme,
		config: OpenTuiConfig,
		onChange: (config: OpenTuiConfig) => void,
		onClose: () => void,
	) {
		this.theme = theme;
		this.config = config;
		this.onChange = onChange;
		this.onClose = onClose;
		this.container = new Box(1, 1, (s: string) => theme.bg("customMessageBg", s));
		this.selectList = new SelectList([], 12, {
			selectedPrefix: (t) => theme.fg("accent", t),
			selectedText: (t) => theme.fg("accent", t),
			description: (t) => theme.fg("muted", t),
			scrollInfo: (t) => theme.fg("dim", t),
			noMatch: (t) => theme.fg("warning", t),
		});
		this.rebuild();
	}

	private applySetting(itemId: string): void {
		this.selectedItemByTab[this.tab] = itemId;
		if (itemId === "wheelScrollLines" && hasNativeFullscreenWheelScroll()) return; // native knob
		const numericItem =
			(this.tab === "features" && (itemId === "wheelScrollLines" || itemId === "selectionTabWidth")) ||
			(this.tab === "segments" && (itemId === "toolsMax" || itemId === "filesMax"));
		if (numericItem) {
			this.openNumberInput(itemId);
			this.invalidate();
			return;
		}
		this.config = handleSettingChange(this.tab, itemId, this.config);
		this.onChange(this.config);
		this.rebuild(itemId);
	}

	private openNumberInput(itemId: string): void {
		const input = new Input();
		input.onSubmit = (value) => {
			let next: OpenTuiConfig | undefined;
			if (itemId === "wheelScrollLines") {
				next = setWheelScrollLines(this.config, value);
			} else if (itemId === "selectionTabWidth") {
				next = setSelectionTabWidthInput(this.config, value);
			} else {
				next = setHudNumber(this.config, itemId as "toolsMax" | "filesMax", value);
			}
			this.numberInput = undefined;
			if (next) {
				if (itemId === "toolsMax" || itemId === "filesMax") {
					next = { ...next, stylePreset: deriveStylePreset(next) };
				}
				this.config = next;
				this.onChange(this.config);
			}
			this.rebuild(itemId);
		};
		input.onEscape = () => {
			this.numberInput = undefined;
			this.rebuild(itemId);
		};
		this.numberInput = { itemId, input };
		this.rebuild(itemId);
	}

	private switchTab(offset: number): void {
		const idx = TABS.indexOf(this.tab);
		this.tab = TABS[(idx + offset + TABS.length) % TABS.length]!;
		this.rebuild();
	}

	private rebuild(preferredItemId = this.selectedItemByTab[this.tab]): void {
		const copy = COPY[this.config.settingsLanguage];
		this.container.clear();
		this.container.addChild(new Text(this.theme.bold(this.theme.fg("accent", copy.title)), 1, 0));

		const tabBar = TABS.map((tab) => {
			const active = tab === this.tab;
			const label = active ? `[${copy.tabs[tab]}]` : ` ${copy.tabs[tab]} `;
			return active ? this.theme.fg("accent", label) : this.theme.fg("dim", label);
		}).join(" ");
		this.container.addChild(new Text(tabBar, 1, 0));
		this.container.addChild(new Text(this.theme.fg("dim", copy.hint), 1, 0));

		const editingId = this.numberInput?.itemId;
		const items = buildItems(this.tab, this.config).map((item) => {
			const editing = item.id === editingId;
			return {
				value: item.id,
				label: editing
					? (this.compact ? `${item.label}:` : item.label)
					: (this.compact ? `${item.label}: ${item.currentValue}` : item.label),
				description: editing || this.compact ? undefined : item.currentValue,
			} as SelectItem;
		});
		this.selectList = new SelectList(items, Math.min(items.length, 10), {
			selectedPrefix: (t) => this.theme.fg("accent", t),
			selectedText: (t) => this.theme.fg("accent", t),
			description: (t) => this.theme.fg("muted", t),
			scrollInfo: (t) => this.theme.fg("dim", t),
			noMatch: (t) => this.theme.fg("warning", t),
		});
		const selectedIndex = items.findIndex((item) => item.value === preferredItemId);
		if (selectedIndex >= 0) {
			this.selectList.setSelectedIndex(selectedIndex);
		}
		this.selectedItemByTab[this.tab] = this.selectList.getSelectedItem()?.value;
		this.selectList.onSelectionChange = (item) => {
			this.selectedItemByTab[this.tab] = item.value;
		};
		this.selectList.onSelect = (item) => {
			this.applySetting(item.value);
		};
		this.selectList.onCancel = () => {
			this.onClose();
		};
		this.container.addChild(this.selectList);
		if (this.numberInput && editingId !== undefined) {
			const input = this.numberInput.input;
			input.focused = true;
			const labels = copy.labels as Record<string, string>;
			const prompt =
				editingId === "wheelScrollLines"
					? copy.values.wheelPrompt(this.config.fullscreen.wheelScrollLines)
					: editingId === "selectionTabWidth"
					? copy.values.tabWidthPrompt
					: editingId === "toolsMax"
						? copy.values.countPrompt(labels.hudToolsMax ?? editingId, this.config.hud.toolsMax)
						: copy.values.countPrompt(labels.hudFilesMax ?? editingId, this.config.hud.filesMax);
			const inputGroup = new Box(4, 0);
			inputGroup.addChild(new Text(
				this.theme.fg("muted", prompt),
				0,
				0,
			));
			inputGroup.addChild(input);
			this.container.addChild(inputGroup);
		}

		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	handleInput(data: string): void {
		if (this.numberInput) {
			this.numberInput.input.handleInput(data);
			this.invalidate();
			return;
		}
		if (matchesKey(data, Key.tab) || matchesKey(data, Key.right)) {
			this.switchTab(1);
			this.invalidate();
			return;
		}
		if (matchesKey(data, Key.shift("tab")) || matchesKey(data, Key.left)) {
			this.switchTab(-1);
			this.invalidate();
			return;
		}
		if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
			this.onClose();
			return;
		}
		if (matchesKey(data, Key.space) || data === " ") {
			const selected = this.selectList.getSelectedItem();
			if (selected) this.applySetting(selected.value);
		} else {
			this.selectList.handleInput?.(data);
		}
		this.invalidate();
	}

	render(width: number): string[] {
		const compact = width <= 60;
		if (compact !== this.compact) {
			this.compact = compact;
			this.rebuild();
		}
		if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
		this.cachedWidth = width;
		// Copy: pi-tui ≥1.6 hands back the container's cached (readonly) render
		// array while its children are unchanged — it must not become ours to serve.
		this.cachedLines = [...this.container.render(width)];
		return this.cachedLines;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
		this.container.invalidate();
	}
}

export function registerSettingsCommand(
	pi: ExtensionAPI,
	hooks: {
		getConfig: () => OpenTuiConfig;
		onConfigChanged: (config: OpenTuiConfig) => void;
		onOverlayClosed?: () => void;
	},
): void {
	pi.registerCommand("*tui", {
		description: "Open the asterisk-tui settings UI",
		handler: async (_args, ctx: ExtensionContext) => {
			if (!ctx.hasUI) return;
		await ctx.ui.custom<void>((tui: TUI, theme, _kb, done) => {
			const ui = new SettingsUi(
				theme,
				hooks.getConfig(),
				(config) => hooks.onConfigChanged(config),
				() => done(undefined),
			);
			return {
				render: (w: number) => ui.render(w),
				invalidate: () => ui.invalidate(),
				handleInput: (data: string) => {
					ui.handleInput(data);
					tui.requestRender();
				},
			};
		}, { overlay: true });
		// Overlay is closed and focus is back on the editor. Deferred UI changes
		// (e.g. toggling the extension) run here, so pi core's focus restore
		// cannot strand the overlay without keyboard input.
		hooks.onOverlayClosed?.();
		},
	});
}

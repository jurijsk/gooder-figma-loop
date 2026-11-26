export {
	FigmaClient,
	createFigmaClient,
	type FigmaClientOptions,
	type GetImagesOptions,
	type GetFileOptions,
	type GetNodesOptions,
	type PostCommentOptions,
	type RawResponseContext,
} from './client.js';
export { groupCommentThreads, renderCommentThreads, commentNodeId, figmaCommentUrl, type CommentThread, type GroupThreadsOptions } from './comments.js';
export { FigmaApiError, withRetry, isRetriableStatus, missingScope, explainFigmaApiError, type RetryOptions } from './errors.js';
export { downloadAsset, downloadAssetToBuffer, exportNodesAsSvg, type DownloadOptions, type ExportSvgOptions, type ExportSvgResult } from './assets.js';
export {
	slugifyIconName,
	normalizeNodeId,
	resolveExportName,
	extractVariantValues,
	isBaseFigmaName,
	isClassFigmaName,
	toCssVar,
	toClassName,
	cssIdentifierOf,
	bareFigmaName,
	snakeFigmaName,
	kebabToSnake,
} from './naming.js';
export { parseFigmaUrl, isFigmaUrl, looksLikeNodeIds, type ParsedFigmaUrl, type FigmaUrlKind } from './urls.js';
export { transformSvg, rgbToHex, type TransformMode, type TransformOptions, type TransformContext, type TransformResult, type TransformStyleMeta, type TokenBinding } from './transform-svg.js';
export {
	lintNodes,
	runRulesOnResponse,
	renderReportMarkdown,
	figmaNodeLink,
	walkNode,
	isIgnoredLayer,
	isPlaceholderInstance,
	isDesignTimeInstance,
	buildLocalComponentChildMap,
	buildMasterIndex,
	RULES,
	type Finding,
	type LintReport,
	type LintStats,
	type LintContext,
	type LintOptions,
	type EmitFinding,
	type LocalComponentInfo,
	type NodeRule,
	type NodeRuleVisitCtx,
	type Rule,
	type WalkVisitResult,
} from './lint.js';
export { parsePaletteCss, normalizeHex, type Palette } from './palette.js';
export { canonicalizeStyleRefs } from './blueprint.js';
export { checkPrerequisites, ensurePrerequisitesOrExit, renderPrereqMessages, type PrereqRequirements, type PrereqStatus } from './check.js';
export {
	applyCompactionRules,
	compactBoundColors,
	compactBoundTextStyle,
	compactDefaults,
	compactStyleDefaults,
	compactComponentPropertyDefaults,
	compactGeometry,
	rgbaToHex,
} from './blueprint-compact.js';
export { emitTokensCss, type EmitTokensCssOptions } from './raw-css-emitter.js';
export {
	loadDesignTokens,
	defaultDesignTokensPath,
	figmaLoopTempDir,
	createTokenIndex,
	DesignTokensStubError,
	type DesignTokens,
	type Collection,
	type Variable,
	type Style,
	type Component,
	type ResolvedVariable,
	type ResolvedStyle,
	type AliasRef,
	type AliasStep,
	type AliasChain,
	type ModeValue,
	type LeafValue,
	type Tier,
	type VariableType,
	type StyleType,
	type TokenIndex,
} from './design-tokens.js';
export {
	planNodes,
	runPlanOnResponse,
	renderPlanMarkdown,
	figmaNameToVueComponent,
	classNameFromLayerName,
	propNameFromLayerName,
	extractCssClasses,
	extractVueHint,
	isPascalCaseFigmaName,
	RULES as PLAN_RULES,
	type PlanReport,
	type PlanFinding,
	type PlanStats,
	type PlanContext,
	type PlanInspections,
	type PlanOptions,
	type PlanRule,
	type PlanRuleId,
} from './plan.js';

// Re-export the subset of Figma's own response types we actually use, so callers
// can reference them without adding @figma/rest-api-spec as their own dependency.
export type {
	GetFileResponse,
	GetFileNodesResponse,
	GetFileComponentsResponse,
	GetFileComponentSetsResponse,
	GetFileStylesResponse,
	GetLocalVariablesResponse,
	GetImagesResponse,
	GetCommentsResponse,
	PostCommentResponse,
	Comment,
} from '@figma/rest-api-spec';

/**
 * Assembled `RULES` array. Rules run in the order listed here; each is invoked per node-visit by the unified walker (`runUnifiedWalk` in `../lint.ts`).
 *
 * Adding a rule: drop a new file in this directory exporting a `NodeRule`, import + register it here.
 */

import type { Rule } from '../lint.js';
import { autoLayoutChildSizingRule } from './auto-layout-child-sizing.js';
import { classWithAliasRule } from './class-with-alias.js';
import { dashPrefixVariableRule } from './dash-prefix-variable.js';
import { defaultLayerNameRule } from './default-layer-name.js';
import { designTimeStyleRule } from './design-time-style.js';
import { designTimeVariableRule } from './design-time-variable.js';
import { kebabNamedGlobalClassRule } from './kebab-named-global-class.js';
import { kebabNamedVariableRule } from './kebab-named-variable.js';
import { pendingDesignGapRule } from './pending-design-gap.js';
import { remotePhantomComponentRule } from './remote-phantom-component.js';
import { replaceNotOverriddenRule } from './replace-not-overridden.js';
import { unboundFillRule } from './unbound-fill.js';
import { unboundStrokeRule } from './unbound-stroke.js';
import { unboundTextStyleRule } from './unbound-text-style.js';
import { unknownTokenBindingRule } from './unknown-token-binding.js';
import { unlinkedLibraryVariableRule } from './unlinked-library-variable.js';

export const RULES: Rule[] = [
	remotePhantomComponentRule,
	autoLayoutChildSizingRule,
	defaultLayerNameRule,
	dashPrefixVariableRule,
	kebabNamedVariableRule,
	classWithAliasRule,
	kebabNamedGlobalClassRule,
	unboundFillRule,
	unboundStrokeRule,
	unboundTextStyleRule,
	unknownTokenBindingRule,
	unlinkedLibraryVariableRule,
	designTimeStyleRule,
	designTimeVariableRule,
	replaceNotOverriddenRule,
	pendingDesignGapRule,
];

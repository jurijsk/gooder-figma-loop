import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Reports and dumps the tests write go to the package's own git-ignored tmp/.
const packageRoot = dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => ({
	test: {
		env: {
			...loadEnv(mode ?? 'test', process.cwd(), ''),
			FIGMA_LOOP_TEMP_DIR: resolve(packageRoot, 'tmp'),
		},
	},
}));

import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
export default tseslint.config({ ignores: ['dist/**', 'node_modules/**', 'public/points-ui.js', 'public/landing.js', 'public/brand-ui.js', 'public/catalog.js','public/navbar-options.js','public/mobile-app.js','public/shared-market-preview.js','public/plot-markets.js','public/resolution.js','public/payout-showcase.js', 'public/streamer-ui.js', 'public/lol-operator.js', 'public/consoles.js', 'public/funding-ui.js', 'public/surfaces.js', 'test-results/**'] }, js.configs.recommended, ...tseslint.configs.recommended, { languageOptions: { globals: { ...globals.node, ...globals.browser } }, rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] } });

// @ts-check
import js from '@eslint/js';
import security from 'eslint-plugin-security';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', 'dist/', '.wrangler/', 'coverage/', 'public/'] },
  js.configs.recommended,
  security.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.serviceworker, ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // Object keys here come from fixed allowlists (lib.STYLES via Object.hasOwn), not user-built paths.
      'security/detect-object-injection': 'off',
    },
  },
];

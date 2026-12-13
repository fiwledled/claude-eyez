import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const PRIVACY_MESSAGE = 'Claude Eyez must never read cookies, storage or form values (see SECURITY.md).';

export default defineConfig(
  { ignores: ['**/dist/**', '**/node_modules/**', 'claude-plugin/server/claude-eyez-mcp.mjs', 'claude-plugin/server/native-host.mjs', 'release/**', '.test-dist/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Code that runs inside web pages / the extension.
    files: ['extension/**/*.ts', 'shared/**/*.ts'],
    languageOptions: { globals: globals.browser },
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'document', property: 'cookie', message: PRIVACY_MESSAGE },
        { object: 'window', property: 'localStorage', message: PRIVACY_MESSAGE },
        { object: 'window', property: 'sessionStorage', message: PRIVACY_MESSAGE },
        { object: 'window', property: 'indexedDB', message: PRIVACY_MESSAGE },
        { object: 'browser', property: 'cookies', message: PRIVACY_MESSAGE },
        { object: 'chrome', property: 'cookies', message: PRIVACY_MESSAGE },
        { object: 'browser', property: 'history', message: PRIVACY_MESSAGE },
        { object: 'browser', property: 'storage', message: PRIVACY_MESSAGE },
        { object: 'navigator', property: 'sendBeacon', message: 'No network from the extension.' },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'localStorage', message: PRIVACY_MESSAGE },
        { name: 'sessionStorage', message: PRIVACY_MESSAGE },
        { name: 'indexedDB', message: PRIVACY_MESSAGE },
        { name: 'fetch', message: 'The extension must not use the network.' },
        { name: 'XMLHttpRequest', message: 'The extension must not use the network.' },
        { name: 'WebSocket', message: 'The extension must not use the network.' },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "MemberExpression[property.name='value']", message: 'Never read form field values (.value).' },
      ],
    },
  },
  {
    files: ['mcp-server/**/*.ts', '**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
);

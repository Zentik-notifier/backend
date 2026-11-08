// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
    },
  },
  {
    // Legacy code: TypeORM/Express/JSON payloads and jest mocks are loosely
    // typed; the no-unsafe-* family fires ~3000 times (1000+ in specs) and
    // fixing it needs a repo-wide typing refactor. Kept off until then.
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
    },
  },
  {
    // Legacy style, behaviour-neutral, fires ~100 times: empty best-effort
    // catch blocks, lazy require() of optional/native modules, async methods
    // that satisfy an async interface without awaiting, async callbacks passed
    // to event emitters/schedulers, and declarations inside switch cases.
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-misused-promises': 'off',
      'no-case-declarations': 'off',
      // Unused catch bindings and unused function parameters (interface
      // conformity, Nest decorators) are noise; unused locals/imports still fail.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'none',
          caughtErrors: 'none',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  {
    // jest idiom: expect(service.method) / mock.method references are not
    // unbound-method bugs; 286 hits, all in specs.
    files: ['**/*.spec.ts', 'test/**/*.ts'],
    rules: {
      // Spec scaffolding keeps injected mocks that a given spec may not use.
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-unsafe-enum-comparison': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/require-await': 'off',
    },
  },
);

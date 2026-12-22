'use strict';
//налаштування ESLint: рекомендовані правила, окремо для сервера (Node.js) і для сторінок (браузер)

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/', 'data/', 'logs/', 'backups/'] },
  js.configs.recommended,
  {
    files: ['src/**/*.js', 'test/**/*.js', 'scripts/**/*.js', 'eslint.config.js'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser },
  },
  {
    rules: {
      //параметри, що починаються з _, потрібні за сигнатурою і можуть не використовуватися
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
];
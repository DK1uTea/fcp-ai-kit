import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    __FCP_SKILL__: JSON.stringify(readFileSync('skills/fcp-rough-cut/SKILL.md', 'utf8')),
    __FCP_RULES__: JSON.stringify(readFileSync('rules/fcp-editing-rules.md', 'utf8')),
    __FCP_PLUGIN__: JSON.stringify(readFileSync('plugin/plugin.json', 'utf8')),
  },
  test: { include: ['tests/**/*.test.ts'] },
});

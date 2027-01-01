import { build } from 'esbuild';
import { chmod, readFile } from 'node:fs/promises';

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/server.mjs',
  platform: 'node',
  format: 'esm',
  target: 'node20',
  bundle: true,
  minify: true,
  legalComments: 'inline',
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
  },
  define: {
    __FCP_SKILL__: JSON.stringify(await readFile('skills/fcp-rough-cut/SKILL.md', 'utf8')),
    __FCP_RULES__: JSON.stringify(await readFile('rules/fcp-editing-rules.md', 'utf8')),
    __FCP_PLUGIN__: JSON.stringify(await readFile('plugin/plugin.json', 'utf8')),
  },
});

await chmod('dist/server.mjs', 0o755);

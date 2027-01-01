import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { doctor } from './doctor/doctor.js';
import { createServer } from './server.js';
import { configFormats, configureAgents, printConfig, stdioEntry } from './setup/agents.js';

const usage = `FCP AI Kit
  fcp-ai-kit                                  Start the stdio MCP server
  fcp-ai-kit --setup [--agents auto|all|LIST]   Configure AI agents
  fcp-ai-kit --uninstall [--agents all|LIST]   Remove agent configuration
  fcp-ai-kit --doctor                         Inspect dependencies and agent configuration
  fcp-ai-kit --print-config [--format json|toml|cli]
`;

async function main() {
  const { values } = parseArgs({
    options: {
      setup: { type: 'boolean' }, uninstall: { type: 'boolean' }, doctor: { type: 'boolean' },
      'print-config': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      agents: { type: 'string' }, format: { type: 'string' },
    },
  });
  const count = [values.setup, values.uninstall, values.doctor, values['print-config'], values.help].filter(Boolean).length;
  if (count > 1 || (values.agents !== undefined && !values.setup && !values.uninstall) ||
      (values.format !== undefined && !values['print-config'])) throw new Error('Invalid flag combination. Run with --help.');
  const path = fileURLToPath(import.meta.url);
  if (values.help) {
    process.stdout.write(usage);
  } else if (values.setup || values.uninstall) {
    const result = await configureAgents(values.setup ? 'setup' : 'uninstall',
      values.agents ?? (values.setup ? 'auto' : 'all'), path);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.results.some(({ ok }) => !ok)) process.exitCode = 1;
  } else if (values['print-config']) {
    const format = configFormats.find((supported) => supported === (values.format ?? 'json'));
    if (!format) throw new Error('Expected --format json, toml, or cli');
    process.stdout.write(printConfig(await stdioEntry(path), format));
  } else if (values.doctor) {
    process.stdout.write(JSON.stringify(await doctor(), null, 2) + '\n');
  } else {
    const server = createServer();
    await server.connect(new StdioServerTransport());
  }
}

main().catch((error: Error) => {
  process.stderr.write(`fcp-ai-kit: ${error.message}\n`);
  process.exitCode = 1;
});

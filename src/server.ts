import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import packageInfo from '../package.json' with { type: 'json' };
import { liveTools } from './tools/live.js';
import { motionTools } from './tools/motion.js';
import { silenceTools } from './tools/silence.js';
import { timelineTools } from './tools/timeline.js';

export function createServer() {
  const server = new McpServer({ name: packageInfo.name, version: packageInfo.version }, {
    instructions: 'Use FCPXML first. Inspect, batch edits to a new file, validate, then import. Timeline seconds are relative to project start.',
  });
  timelineTools(server);
  motionTools(server);
  silenceTools(server);
  liveTools(server);
  return server;
}

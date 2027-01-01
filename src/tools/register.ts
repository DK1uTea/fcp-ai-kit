import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

export const path = z.string().min(1);
export const index = z.number().int().nonnegative();
export const seconds = z.number().nonnegative();
export const page = { start: index.default(0), limit: z.number().int().min(1).max(200).default(80) };
export const timelineInput = { path, projectIndex: index.default(0) };
export const editInput = { ...timelineInput, outputPath: path.optional(), inPlace: z.boolean().optional() };
export const readOnly = { readOnlyHint: true, openWorldHint: false };

export function register<T extends z.ZodType>(
  server: McpServer, name: string, description: string, inputSchema: T,
  handler: (args: z.output<T>) => Promise<Record<string, unknown>>,
  annotations?: ToolAnnotations,
) {
  server.registerTool<z.ZodType, z.ZodType>(name, { description, inputSchema, annotations }, async (args) => {
    try {
      const output = await handler(inputSchema.parse(args));
      const text = JSON.stringify(output);
      return {
        structuredContent: output,
        content: [{ type: 'text' as const, text }],
        ...(output.ok === false ? { isError: true } : {}),
      };
    } catch (error) {
      const output = { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 1600) };
      return { structuredContent: output, content: [{ type: 'text' as const, text: JSON.stringify(output) }], isError: true };
    }
  });
}

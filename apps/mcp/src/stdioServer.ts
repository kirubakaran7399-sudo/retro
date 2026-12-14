import readline from 'node:readline';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
  handler: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26']);

function formatResponse(id: string | number | null, result: unknown): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}

function formatError(id: string | number | null, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
}

export class RetroMcpServer {
  private readonly toolsByName: Map<string, McpToolDefinition>;

  constructor(
    private readonly serverInfo: { name: string; version: string },
    tools: McpToolDefinition[],
  ) {
    this.toolsByName = new Map(tools.map((t) => [t.name, t]));
  }

  async handleMessage(rawLine: string): Promise<string | null> {
    const trimmed = rawLine.trim();
    if (!trimmed) return null;

    let msg: JsonRpcRequest;
    try {
      msg = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      return formatError(null, -32700, 'Parse error');
    }

    const id = msg.id !== undefined ? msg.id : null;
    const isNotification = msg.id === undefined;

    if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
      return null;
    }

    if (msg.method === 'initialize') {
      const requested =
        typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2024-11-05';
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
        ? requested
        : '2024-11-05';
      return formatResponse(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: this.serverInfo,
      });
    }

    if (msg.method === 'ping') {
      return formatResponse(id, {});
    }

    if (msg.method === 'tools/list') {
      return formatResponse(id, {
        tools: Array.from(this.toolsByName.values()).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    }

    if (msg.method === 'tools/call') {
      const params = msg.params ?? {};
      const toolName = typeof params.name === 'string' ? params.name : '';
      const tool = this.toolsByName.get(toolName);
      if (!tool) {
        return formatError(id, -32602, `Unknown tool: ${toolName}`);
      }
      const args =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      try {
        const result = await tool.handler(args);
        const text =
          result === undefined
            ? JSON.stringify({ ok: true })
            : typeof result === 'string'
              ? result
              : JSON.stringify(result, null, 2);
        return formatResponse(id, {
          content: [{ type: 'text', text }],
          structuredContent:
            result && typeof result === 'object' && !Array.isArray(result) ? result : undefined,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return formatResponse(id, {
          isError: true,
          content: [{ type: 'text', text: message }],
        });
      }
    }

    if (isNotification) return null;
    return formatError(id, -32601, `Method not found: ${String(msg.method ?? '')}`);
  }
}

export function startStdioMcpServer(server: RetroMcpServer): void {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  let queue = Promise.resolve();
  rl.on('line', (line) => {
    queue = queue
      .then(async () => {
        const reply = await server.handleMessage(line);
        if (reply !== null) {
          process.stdout.write(`${reply}\n`);
        }
      })
      .catch((err) => {
        console.error('[MCP] Request processing failure:', err);
      });
  });

  rl.on('close', () => {
    void queue.finally(() => {
      process.exit(0);
    });
  });
}

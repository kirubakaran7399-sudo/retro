import readline from 'node:readline';

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  annotations: McpToolAnnotations;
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

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const CHARACTER_LIMIT = 120_000;

const ERROR_HINTS: Array<[RegExp, string]> = [
  [/INVALID_OWNER_PIN/, 'Incorrect Owner PIN. Ask the owner for their 4-8 digit Owner PIN and retry.'],
  [/INVALID_PIN/, 'Incorrect staff PIN. Verify the 4-8 digit PIN or call pos_list_staff with Owner PIN.'],
  [/ORDER_NOT_FOUND/, 'Order ID not found. Call pos_get_open_orders or pos_list_orders to inspect valid order IDs.'],
  [/ORDER_NOT_INVOICED/, 'Order is still open and has no GST invoice yet. Call pos_print_proforma for a draft bill or pos_settle_order to settle it first.'],
  [/CREDIT_NOTE_NOT_FOUND/, 'No Credit Note found for this order. Only voided invoiced orders have a Credit Note; call pos_void_order first if needed.'],
  [/INVALID_OPEN_ORDER_CHANNEL/, 'Open tabs only support DINE_IN or TAKEAWAY. For SWIGGY/ZOMATO aggregator orders, call pos_settle_order directly.'],
  [/INVALID_AGGREGATOR_ID/, 'Swiggy and Zomato orders require a 4-digit externalAggregatorId (e.g. "1234").'],
  [/OUTBOX_ITEM_NOT_FOUND/, 'WhatsApp outbox ID not found. Call pos_list_whatsapp_outbox to check valid IDs.'],
  [/INVALID_SETTING_KEY/, 'Unknown setting key in patch. Call pos_get_settings first to inspect valid RestaurantSettings keys.'],
  [/INVALID_ARGUMENT/, 'Invalid argument type or value. Inspect tool inputSchema and retry.'],
  [/TABLE_ALREADY_OCCUPIED/, 'Target table already has an open order. Call pos_get_open_orders or pass merge target.'],
  [/KOT_NOT_FOUND/, 'KOT ID not found for that order. Call pos_get_order or check pos_list_orders first.'],
  [/MENU_ITEM_NOT_FOUND/, 'Menu item ID not found. Call pos_get_catalog to list valid menu item IDs.'],
  [/ORDER_ALREADY_SETTLED/, 'This order is already settled. Use pos_void_order to issue a Credit Note instead.'],
  [
    /OWNER_PIN_REQUIRED_FOR_DISCOUNT/,
    'Owner PIN is required to apply or increase a discount. Pass ownerPin and retry.',
  ],
  [
    /INVENTORY_ITEM_ALREADY_EXISTS/,
    'A stock item with this name already exists. Call pos_get_inventory_summary to edit the existing item or record a stock movement.',
  ],
  [
    /SHORT_CODE_ALREADY_EXISTS/,
    'Short code is already assigned to another item. Call pos_get_catalog to pick a unique short code.',
  ],
];

function enrichMcpError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  for (const [pattern, hint] of ERROR_HINTS) {
    if (pattern.test(raw)) {
      return raw.includes(hint) ? raw : `${raw} — ${hint}`;
    }
  }
  return raw;
}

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

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return formatError(null, -32700, 'Parse error');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return formatError(null, -32600, 'Invalid Request');
    }

    const msg = parsed as JsonRpcRequest;
    const isNotification = msg.id === undefined;
    const id = isNotification ? null : (msg.id as string | number | null);
    const reply = (payload: string) => (isNotification ? null : payload);

    if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
      return null;
    }

    if (msg.method === 'initialize') {
      const requested =
        typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2024-11-05';
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
        ? requested
        : '2024-11-05';
      return reply(
        formatResponse(id, {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: this.serverInfo,
        }),
      );
    }

    if (msg.method === 'ping') {
      return reply(formatResponse(id, {}));
    }

    if (msg.method === 'tools/list') {
      return reply(
        formatResponse(id, {
          tools: Array.from(this.toolsByName.values()).map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            annotations: t.annotations,
            inputSchema: t.inputSchema,
          })),
        }),
      );
    }

    if (msg.method === 'tools/call') {
      const params = msg.params ?? {};
      const toolName = typeof params.name === 'string' ? params.name : '';
      const tool = this.toolsByName.get(toolName);
      if (!tool) {
        return reply(formatError(id, -32602, `Unknown tool: ${toolName}`));
      }
      if (
        params.arguments !== undefined &&
        (typeof params.arguments !== 'object' || params.arguments === null || Array.isArray(params.arguments))
      ) {
        return reply(formatError(id, -32602, 'INVALID_ARGUMENT: "arguments" must be an object.'));
      }
      const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
      try {
        const result = await tool.handler(args);
        let text =
          result === undefined
            ? JSON.stringify({ ok: true })
            : typeof result === 'string'
              ? result
              : JSON.stringify(result, null, 2);
        const wasTruncated = text.length > CHARACTER_LIMIT;
        if (wasTruncated) {
          text = `${text.slice(0, CHARACTER_LIMIT)}\n\n[Truncated at ${CHARACTER_LIMIT} chars — pass limit, offset, or filter arguments to narrow results.]`;
        }
        return reply(
          formatResponse(id, {
            content: [{ type: 'text', text }],
            structuredContent:
              !wasTruncated && result && typeof result === 'object' && !Array.isArray(result)
                ? result
                : undefined,
          }),
        );
      } catch (err) {
        return reply(
          formatResponse(id, {
            isError: true,
            content: [{ type: 'text', text: enrichMcpError(err) }],
          }),
        );
      }
    }

    if (isNotification) return null;
    return formatError(id, -32601, `Method not found: ${String(msg.method ?? '')}`);
  }
}

export function startStdioMcpServer(server: RetroMcpServer, onClose?: () => void): void {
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
      try {
        onClose?.();
      } finally {
        process.exit(0);
      }
    });
  });
}

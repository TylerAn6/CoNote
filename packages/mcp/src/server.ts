// Minimal, zero-dependency MCP stdio server (JSON-RPC 2.0, newline-delimited).
// Designed to plug straight into iKi's MCP Code Mode (`exposureMode = "code"`).

import { createInterface } from 'node:readline';

import { BridgeClient } from '../../bridge/src/index.ts';
import { callDawTool, DAW_TOOLS } from './tools.ts';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export function createMcpHandler(bridge = new BridgeClient()) {
  const ctx = { bridge };

  return async function handleMessage(req: JsonRpcRequest): Promise<Record<string, unknown> | null> {
    const { id, method, params } = req;

    // Notifications (no id) require no response.
    if (method === 'notifications/initialized' || id === undefined) {
      return null;
    }

    try {
      switch (method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'conote', version: '0.1.0' },
            },
          };

        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };

        case 'tools/list':
          return { jsonrpc: '2.0', id, result: { tools: DAW_TOOLS } };

        case 'tools/call': {
          const toolName = typeof params?.name === 'string' ? params.name : '';
          const toolArgs =
            typeof params?.arguments === 'object' && params.arguments !== null
              ? (params.arguments as Record<string, unknown>)
              : {};
          try {
            const output = await callDawTool(ctx, toolName, toolArgs);
            return {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
                isError: false,
              },
            };
          } catch (err) {
            return {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: (err as Error).message }],
                isError: true,
              },
            };
          }
        }

        default:
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          };
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: (err as Error).message },
      };
    }
  };
}

export function startStdioMcpServer(bridge = new BridgeClient()): void {
  const handle = createMcpHandler(bridge);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n',
      );
      return;
    }
    const res = await handle(req);
    if (res) {
      process.stdout.write(JSON.stringify(res) + '\n');
    }
  });
}

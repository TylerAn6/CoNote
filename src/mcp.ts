#!/usr/bin/env node
// CoNote MCP stdio entrypoint for iKi (and any MCP client).
// Usage: node src/mcp.ts

import { startStdioMcpServer } from '../packages/mcp/src/index.ts';

startStdioMcpServer();

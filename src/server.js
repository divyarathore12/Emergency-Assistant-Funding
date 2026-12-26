import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { closeDatabasePool } from "./configuration/database.js";
import { logger } from "./logger.js";
import { createAssistanceMcpServer } from "./mcp/mcpTools.js";

// Entry point for the local stdio MCP server.
// All logs go strictly to stderr so stdout carries only MCP JSON-RPC protocol messages.

const mcpServer = createAssistanceMcpServer();
const transport = new StdioServerTransport();

async function shutdownCleanly(signalName) {
  logger.info("Shutting down MCP server.", { signal: signalName });
  await mcpServer.close();
  await closeDatabasePool();
  process.exit(0);
}

process.on("SIGINT", () => {
  shutdownCleanly("SIGINT").catch(() => process.exit(1));
});

process.on("SIGTERM", () => {
  shutdownCleanly("SIGTERM").catch(() => process.exit(1));
});

try {
  await mcpServer.connect(transport);
  logger.info("Emergency Assistance MCP server started on stdio.", {
    staffIdConfigured: Boolean(process.env.STAFF_ID?.trim())
  });
} catch (error) {
  logger.error("Failed to start MCP server.", { message: error.message });
  await closeDatabasePool();
  process.exit(1);
}

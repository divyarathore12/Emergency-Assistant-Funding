import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resetAndSeedDatabase } from "../scripts/setupDatabase.js";
import { closeDatabasePool } from "../src/configuration/database.js";
import { ERROR_CODES } from "../src/helpers/applicationError.js";

// Spawns the real MCP server over stdio as the specified fixture staff identity.
async function withMcpClient(staffId, runSteps) {
  const clientEnv = {
    ...process.env,
    STAFF_ID: staffId
  };

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--env-file-if-exists=.env", "src/server.js"],
    env: clientEnv,
    stderr: "pipe"
  });

  const client = new Client({
    name: "bonterra-e2e-test-client",
    version: "1.0.0"
  });

  await client.connect(transport);

  try {
    return await runSteps(client);
  } finally {
    await client.close();
  }
}

function parseErrorPayload(toolResult) {
  assert.equal(toolResult.isError, true);
  const textContent = toolResult.content?.[0]?.text;
  assert.ok(textContent, "Expected error text content from MCP tool.");
  return JSON.parse(textContent).error;
}

describe("MCP Server End-to-End (stdio)", () => {
  before(async () => {
    await resetAndSeedDatabase();
    await closeDatabasePool();
  });

  test("REQ-01/12/13/14/16: full lifecycle and security checks through real MCP stdio protocol", async () => {
    let createdRequestId;

    // 1. Case worker discovers tools, creates a $300 request, and is blocked from approving.
    await withMcpClient("cb_case_worker_1", async (client) => {
      const toolList = await client.listTools();
      const toolNames = toolList.tools.map((tool) => tool.name).sort();

      assert.deepEqual(toolNames, [
        "approve_request",
        "create_assistance_request",
        "get_funding_summary",
        "get_request",
        "list_funds",
        "list_participants",
        "list_requests",
        "record_payment",
        "reject_request"
      ]);

      const createResult = await client.callTool({
        name: "create_assistance_request",
        arguments: {
          participantId: "cb_participant_1",
          fundId: "cb_fund_rent",
          amountDollars: "300.00",
          purpose: "E2E emergency rent support"
        }
      });

      assert.notEqual(createResult.isError, true);
      assert.equal(createResult.structuredContent.request.status, "Pending");
      assert.equal(createResult.structuredContent.request.amountCents, 30_000);
      createdRequestId = createResult.structuredContent.request.id;

      // Case worker cannot approve their own request.
      const forbiddenResult = await client.callTool({
        name: "approve_request",
        arguments: { requestId: createdRequestId }
      });
      assert.equal(parseErrorPayload(forbiddenResult).code, ERROR_CODES.FORBIDDEN_ROLE);
    });

    // 2. Program manager approves the request.
    await withMcpClient("cb_program_manager_1", async (client) => {
      const approveResult = await client.callTool({
        name: "approve_request",
        arguments: {
          requestId: createdRequestId,
          decisionNote: "Approved in E2E test"
        }
      });

      assert.notEqual(approveResult.isError, true);
      assert.equal(approveResult.structuredContent.request.status, "Approved");
      assert.equal(approveResult.structuredContent.fund.committedCents, 30_000);
      assert.equal(approveResult.structuredContent.fund.availableCents, 970_000);
    });

    // 3. Finance staff records payment, verifies duplicate retry is blocked, checks final summary.
    await withMcpClient("cb_finance_staff_1", async (client) => {
      const payResult = await client.callTool({
        name: "record_payment",
        arguments: {
          requestId: createdRequestId,
          paymentNote: "Simulated ACH #2001"
        }
      });

      assert.notEqual(payResult.isError, true);
      assert.equal(payResult.structuredContent.request.status, "Paid");
      assert.equal(payResult.structuredContent.fund.committedCents, 0);
      assert.equal(payResult.structuredContent.fund.paidCents, 30_000);
      assert.equal(payResult.structuredContent.fund.availableCents, 970_000);

      const retryResult = await client.callTool({
        name: "record_payment",
        arguments: { requestId: createdRequestId }
      });
      assert.equal(parseErrorPayload(retryResult).code, ERROR_CODES.DUPLICATE_PAYMENT);

      const summaryResult = await client.callTool({
        name: "get_funding_summary",
        arguments: { fundId: "cb_fund_rent" }
      });
      assert.notEqual(summaryResult.isError, true);
      assert.equal(summaryResult.structuredContent.totals.committedFormatted, "$0.00");
      assert.equal(summaryResult.structuredContent.totals.paidFormatted, "$300.00");
      assert.equal(summaryResult.structuredContent.totals.availableFormatted, "$9,700.00");
    });

    // 4. Harbor Aid staff cannot see Community Bridge's request over MCP.
    await withMcpClient("ha_case_worker_1", async (client) => {
      const crossTenantResult = await client.callTool({
        name: "get_request",
        arguments: { requestId: createdRequestId }
      });
      assert.equal(parseErrorPayload(crossTenantResult).code, ERROR_CODES.NOT_FOUND);
    });

    // 5. Missing STAFF_ID must be rejected cleanly over MCP.
    await withMcpClient("", async (client) => {
      const missingIdentityResult = await client.callTool({
        name: "list_funds",
        arguments: {}
      });
      assert.equal(parseErrorPayload(missingIdentityResult).code, ERROR_CODES.MISSING_IDENTITY);
    });
  });
});

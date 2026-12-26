import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { closeDatabasePool } from "../src/configuration/database.js";
import { resetAndSeedDatabase } from "./setupDatabase.js";

// Reproducible MCP client demonstration (no LLM required).
// Starts the real MCP server over stdio for each role in sequence:
//   1. Case worker discovers tools and submits a $300.00 request (Pending)
//   2. Program manager approves the request (Approved -> $300 committed, $9,700 available)
//   3. Finance staff records payment (Paid -> $300 paid, $0 committed, $9,700 available)
//   4. Finance staff retrieves the final funding summary

async function withMcpClient(staffId, runSteps) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--env-file-if-exists=.env", "src/server.js"],
    env: {
      ...process.env,
      STAFF_ID: staffId
    },
    stderr: "pipe"
  });

  const client = new Client({
    name: "bonterra-demo-client",
    version: "1.0.0"
  });

  await client.connect(transport);

  try {
    return await runSteps(client);
  } finally {
    await client.close();
  }
}

function assertToolSucceeded(stepName, toolResult) {
  if (toolResult.isError) {
    const errorText = toolResult.content?.[0]?.text || "Unknown MCP tool error";
    throw new Error(`${stepName} failed:\n${errorText}`);
  }
}

async function runDemo() {
  console.log("0. Resetting and seeding PostgreSQL database...");
  await resetAndSeedDatabase();
  await closeDatabasePool();

  let requestId;

  console.log("\n1. Connecting as Case Worker (cb_case_worker_1)...");
  await withMcpClient("cb_case_worker_1", async (client) => {
    const discovered = await client.listTools();
    console.log(
      "   Discovered MCP tools:",
      discovered.tools.map((tool) => tool.name).join(", ")
    );

    const createResult = await client.callTool({
      name: "create_assistance_request",
      arguments: {
        participantId: "cb_participant_1",
        fundId: "cb_fund_rent",
        amountDollars: "300.00",
        purpose: "Emergency rent assistance (demo)"
      }
    });
    assertToolSucceeded("create_assistance_request", createResult);

    const createdRequest = createResult.structuredContent.request;
    requestId = createdRequest.id;
    console.log(
      `   Created request ${requestId}: status=${createdRequest.status}, amount=${createdRequest.amountFormatted}`
    );
  });

  console.log("\n2. Connecting as Program Manager (cb_program_manager_1)...");
  await withMcpClient("cb_program_manager_1", async (client) => {
    const approveResult = await client.callTool({
      name: "approve_request",
      arguments: {
        requestId,
        decisionNote: "Verified eviction prevention notice"
      }
    });
    assertToolSucceeded("approve_request", approveResult);

    const { request, fund } = approveResult.structuredContent;
    console.log(
      `   Approved request ${request.id}: status=${request.status} | fund committed=${fund.committedFormatted}, available=${fund.availableFormatted}`
    );
  });

  console.log("\n3. Connecting as Finance Staff (cb_finance_staff_1)...");
  await withMcpClient("cb_finance_staff_1", async (client) => {
    const paymentResult = await client.callTool({
      name: "record_payment",
      arguments: {
        requestId,
        paymentNote: "Simulated check #DEMO-1001"
      }
    });
    assertToolSucceeded("record_payment", paymentResult);

    const { request, payment } = paymentResult.structuredContent;
    console.log(
      `   Recorded payment ${payment.id} for ${request.id}: status=${request.status}, amount=${payment.amountFormatted}`
    );

    const summaryResult = await client.callTool({
      name: "get_funding_summary",
      arguments: { fundId: "cb_fund_rent" }
    });
    assertToolSucceeded("get_funding_summary", summaryResult);

    const totals = summaryResult.structuredContent.totals;
    console.log("\n4. Final Funding Summary (cb_fund_rent):");
    console.log(`   Allocated: ${totals.allocatedFormatted}`);
    console.log(`   Committed: ${totals.committedFormatted}`);
    console.log(`   Paid:      ${totals.paidFormatted}`);
    console.log(`   Available: ${totals.availableFormatted}`);
  });

  console.log("\nDemo completed successfully.");
}

runDemo().catch((error) => {
  console.error("Demo failed:", error.message);
  process.exitCode = 1;
});

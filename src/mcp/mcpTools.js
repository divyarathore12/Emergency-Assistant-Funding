import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { resolveCurrentCaller } from "../authentication/authentication.js";
import { ApplicationError, ERROR_CODES } from "../helpers/applicationError.js";
import { logger } from "../logger.js";
import {
  approveAssistanceRequest,
  createAssistanceRequest,
  getFundingSummary,
  getRequestDetails,
  listFunds,
  listParticipants,
  listRequests,
  recordAssistancePayment,
  rejectAssistanceRequest
} from "../services/assistanceService.js";

// ----- Reusable Zod output schemas -----

const participantSchema = z.object({
  id: z.string(),
  fullName: z.string(),
  email: z.string().nullable()
});

const fundSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  nonprofitId: z.string(),
  allocatedCents: z.number().int(),
  allocatedFormatted: z.string(),
  committedCents: z.number().int(),
  committedFormatted: z.string(),
  paidCents: z.number().int(),
  paidFormatted: z.string(),
  availableCents: z.number().int(),
  availableFormatted: z.string()
});

const fundingTotalsSchema = z.object({
  allocatedCents: z.number().int(),
  allocatedFormatted: z.string(),
  committedCents: z.number().int(),
  committedFormatted: z.string(),
  paidCents: z.number().int(),
  paidFormatted: z.string(),
  availableCents: z.number().int(),
  availableFormatted: z.string()
});

const assistanceRequestSchema = z.object({
  id: z.string(),
  nonprofitId: z.string(),
  participantId: z.string(),
  fundId: z.string(),
  createdByStaffId: z.string(),
  purpose: z.string(),
  amountCents: z.number().int(),
  amountFormatted: z.string(),
  status: z.enum(["Pending", "Approved", "Rejected", "Paid"]),
  decidedByStaffId: z.string().nullable(),
  decisionNote: z.string().nullable(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  paidAt: z.string().nullable()
});

const paymentSchema = z.object({
  id: z.string(),
  requestId: z.string(),
  nonprofitId: z.string(),
  fundId: z.string(),
  recordedByStaffId: z.string(),
  amountCents: z.number().int(),
  amountFormatted: z.string(),
  paymentNote: z.string().nullable(),
  paidAt: z.string()
});

// Shared wrapper: resolves caller strictly from STAFF_ID env var, runs the service,
// logs errors to stderr (never stdout), and returns structured MCP results.
async function runAuthenticatedTool(toolName, handlerFunction) {
  try {
    const caller = await resolveCurrentCaller();
    const result = await handlerFunction(caller);

    logger.info("MCP tool succeeded.", {
      toolName,
      staffId: caller.id,
      nonprofitId: caller.nonprofitId
    });

    return {
      structuredContent: result,
      content: [
        {
          type: "text",
          text: JSON.stringify(result, null, 2)
        }
      ]
    };
  } catch (error) {
    const isKnownError = error instanceof ApplicationError;
    const errorCode = isKnownError ? error.code : ERROR_CODES.DATABASE_ERROR;
    const errorMessage = isKnownError
      ? error.message
      : "An unexpected internal error occurred while processing the request.";

    logger.warn("MCP tool failed.", {
      toolName,
      errorCode,
      errorMessage: error.message
    });

    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              error: {
                code: errorCode,
                message: errorMessage
              }
            },
            null,
            2
          )
        }
      ]
    };
  }
}

// Creates and configures the MCP server with all 9 emergency assistance tools.
// None of these tools accept `staffId`, `role`, or `nonprofitId` as input arguments.
export function createAssistanceMcpServer() {
  const mcpServer = new McpServer({
    name: "bonterra-emergency-assistance",
    version: "1.0.0"
  });

  mcpServer.registerTool(
    "list_participants",
    {
      description: "List existing participants belonging to the caller's nonprofit. Accessible to all staff roles.",
      inputSchema: {},
      outputSchema: {
        nonprofitId: z.string(),
        participants: z.array(participantSchema)
      }
    },
    () => runAuthenticatedTool("list_participants", (caller) => listParticipants(caller))
  );

  mcpServer.registerTool(
    "list_funds",
    {
      description: "List grant funds with allocated, committed, paid, and available USD balances for the caller's nonprofit.",
      inputSchema: {},
      outputSchema: {
        nonprofitId: z.string(),
        funds: z.array(fundSummarySchema)
      }
    },
    () => runAuthenticatedTool("list_funds", (caller) => listFunds(caller))
  );

  mcpServer.registerTool(
    "get_funding_summary",
    {
      description: "Get aggregated funding totals and per-fund balances for one fund (when fundId is provided) or all funds in the caller's nonprofit.",
      inputSchema: {
        fundId: z.string().optional().describe("Optional fund ID within the caller's nonprofit.")
      },
      outputSchema: {
        nonprofitId: z.string(),
        totals: fundingTotalsSchema,
        funds: z.array(fundSummarySchema)
      }
    },
    (input) => runAuthenticatedTool("get_funding_summary", (caller) => getFundingSummary(caller, input))
  );

  mcpServer.registerTool(
    "list_requests",
    {
      description: "List assistance requests in the caller's nonprofit with optional status, fundId, or participantId filters.",
      inputSchema: {
        status: z.enum(["Pending", "Approved", "Rejected", "Paid"]).optional(),
        fundId: z.string().optional(),
        participantId: z.string().optional()
      },
      outputSchema: {
        nonprofitId: z.string(),
        requests: z.array(assistanceRequestSchema)
      }
    },
    (input) => runAuthenticatedTool("list_requests", (caller) => listRequests(caller, input))
  );

  mcpServer.registerTool(
    "get_request",
    {
      description: "Retrieve a single assistance request (and its payment record if Paid) within the caller's nonprofit.",
      inputSchema: {
        requestId: z.string().describe("ID of the assistance request.")
      },
      outputSchema: {
        request: assistanceRequestSchema,
        payment: paymentSchema.nullable()
      }
    },
    (input) => runAuthenticatedTool("get_request", (caller) => getRequestDetails(caller, input))
  );

  mcpServer.registerTool(
    "create_assistance_request",
    {
      description: "Submit a new Pending assistance request for an existing participant and fund. Does NOT reserve funds. Requires case_worker role.",
      inputSchema: {
        participantId: z.string().describe("Existing participant ID in the caller's nonprofit."),
        fundId: z.string().describe("Existing fund ID in the caller's nonprofit."),
        amountDollars: z
          .union([z.string(), z.number()])
          .describe("Positive USD amount with at most 2 decimal places (example: '300.00' or 300)."),
        purpose: z.string().describe("Short explanation of essential expense (3-500 characters).")
      },
      outputSchema: {
        request: assistanceRequestSchema
      }
    },
    (input) =>
      runAuthenticatedTool("create_assistance_request", (caller) =>
        createAssistanceRequest(caller, input)
      )
  );

  mcpServer.registerTool(
    "approve_request",
    {
      description: "Atomically approve a Pending assistance request and reserve the full requested amount against the fund. Requires program_manager role.",
      inputSchema: {
        requestId: z.string().describe("ID of the Pending assistance request."),
        decisionNote: z.string().optional().describe("Optional approval note (up to 500 characters).")
      },
      outputSchema: {
        request: assistanceRequestSchema,
        fund: fundSummarySchema
      }
    },
    (input) =>
      runAuthenticatedTool("approve_request", (caller) =>
        approveAssistanceRequest(caller, input)
      )
  );

  mcpServer.registerTool(
    "reject_request",
    {
      description: "Reject a Pending assistance request without changing any fund balances. Requires program_manager role.",
      inputSchema: {
        requestId: z.string().describe("ID of the Pending assistance request."),
        decisionNote: z.string().optional().describe("Optional rejection note (up to 500 characters).")
      },
      outputSchema: {
        request: assistanceRequestSchema
      }
    },
    (input) =>
      runAuthenticatedTool("reject_request", (caller) =>
        rejectAssistanceRequest(caller, input)
      )
  );

  mcpServer.registerTool(
    "record_payment",
    {
      description: "Record a simulated full payment for an Approved request, moving funds from committed to paid exactly once. Requires finance_staff role.",
      inputSchema: {
        requestId: z.string().describe("ID of the Approved assistance request."),
        paymentNote: z.string().optional().describe("Optional payment note (up to 500 characters).")
      },
      outputSchema: {
        request: assistanceRequestSchema,
        payment: paymentSchema,
        fund: fundSummarySchema
      }
    },
    (input) =>
      runAuthenticatedTool("record_payment", (caller) =>
        recordAssistancePayment(caller, input)
      )
  );

  return mcpServer;
}

// Custom error class so every business, validation, or auth failure carries
// a predictable error code that MCP tools can return cleanly.
export class ApplicationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ApplicationError";
    this.code = code;
  }
}

export const ERROR_CODES = {
  MISSING_IDENTITY: "MISSING_IDENTITY",
  UNKNOWN_IDENTITY: "UNKNOWN_IDENTITY",
  FORBIDDEN_ROLE: "FORBIDDEN_ROLE",
  INVALID_INPUT: "INVALID_INPUT",
  NOT_FOUND: "NOT_FOUND",
  INVALID_STATE_TRANSITION: "INVALID_STATE_TRANSITION",
  INSUFFICIENT_FUNDS: "INSUFFICIENT_FUNDS",
  DUPLICATE_PAYMENT: "DUPLICATE_PAYMENT",
  DATABASE_ERROR: "DATABASE_ERROR"
};

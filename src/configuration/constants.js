// Shared business constants used across the database, service, and MCP tools.
// Environment variables (DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, STAFF_ID)
// are loaded by Node's built-in `--env-file-if-exists=.env` flag and read directly
// from process.env so tests can change STAFF_ID dynamically without stale imported values.

export const STAFF_ROLES = {
  CASE_WORKER: "case_worker",
  PROGRAM_MANAGER: "program_manager",
  FINANCE_STAFF: "finance_staff"
};

export const REQUEST_STATUSES = {
  PENDING: "Pending",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  PAID: "Paid"
};

// Maximum single assistance request: $10,000,000.00 (1,000,000,000 cents).
// Keeps all calculations safely inside JavaScript's exact integer range.
export const MAX_AMOUNT_CENTS = 1_000_000_000;

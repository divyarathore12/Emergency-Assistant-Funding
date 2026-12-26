import { queryDatabase } from "../../configuration/database.js";
import { REQUEST_STATUSES } from "../../configuration/constants.js";

// All SQL queries for the `assistance_requests` table live here.
// Every query filters by `nonprofit_id` to enforce tenant boundaries.

const REQUEST_COLUMNS = `
  id, nonprofit_id, participant_id, fund_id, created_by_staff_id,
  purpose, amount_cents, status, decided_by_staff_id, decision_note,
  created_at, decided_at, paid_at
`;

export async function insertAssistanceRequest({
  id,
  nonprofitId,
  participantId,
  fundId,
  createdByStaffId,
  purpose,
  amountCents
}) {
  const result = await queryDatabase(
    `INSERT INTO assistance_requests (
       id, nonprofit_id, participant_id, fund_id, created_by_staff_id,
       purpose, amount_cents, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${REQUEST_COLUMNS}`,
    [id, nonprofitId, participantId, fundId, createdByStaffId, purpose, amountCents, REQUEST_STATUSES.PENDING]
  );

  return result.rows[0];
}

export async function listAssistanceRequestsByNonprofit(nonprofitId, filters = {}) {
  const conditions = ["nonprofit_id = $1"];
  const parameters = [nonprofitId];

  if (filters.status) {
    parameters.push(filters.status);
    conditions.push(`status = $${parameters.length}`);
  }

  if (filters.fundId) {
    parameters.push(filters.fundId);
    conditions.push(`fund_id = $${parameters.length}`);
  }

  if (filters.participantId) {
    parameters.push(filters.participantId);
    conditions.push(`participant_id = $${parameters.length}`);
  }

  const result = await queryDatabase(
    `SELECT ${REQUEST_COLUMNS}
     FROM assistance_requests
     WHERE ${conditions.join(" AND ")}
     ORDER BY created_at DESC, id ASC`,
    parameters
  );

  return result.rows;
}

export async function findAssistanceRequestByIdAndNonprofit(requestId, nonprofitId) {
  const result = await queryDatabase(
    `SELECT ${REQUEST_COLUMNS}
     FROM assistance_requests
     WHERE id = $1 AND nonprofit_id = $2`,
    [requestId, nonprofitId]
  );

  return result.rows[0] ?? null;
}

// Locks the request row inside a transaction so two calls cannot transition it at the same time.
export async function findAssistanceRequestByIdAndNonprofitForUpdate(client, requestId, nonprofitId) {
  const result = await client.query(
    `SELECT ${REQUEST_COLUMNS}
     FROM assistance_requests
     WHERE id = $1 AND nonprofit_id = $2
     FOR UPDATE`,
    [requestId, nonprofitId]
  );

  return result.rows[0] ?? null;
}

export async function markAssistanceRequestApproved(client, requestId, nonprofitId, decidedByStaffId, decisionNote) {
  const result = await client.query(
    `UPDATE assistance_requests
     SET status = $1,
         decided_by_staff_id = $2,
         decision_note = $3,
         decided_at = NOW()
     WHERE id = $4 AND nonprofit_id = $5
     RETURNING ${REQUEST_COLUMNS}`,
    [REQUEST_STATUSES.APPROVED, decidedByStaffId, decisionNote, requestId, nonprofitId]
  );

  return result.rows[0];
}

export async function markAssistanceRequestRejected(client, requestId, nonprofitId, decidedByStaffId, decisionNote) {
  const result = await client.query(
    `UPDATE assistance_requests
     SET status = $1,
         decided_by_staff_id = $2,
         decision_note = $3,
         decided_at = NOW()
     WHERE id = $4 AND nonprofit_id = $5
     RETURNING ${REQUEST_COLUMNS}`,
    [REQUEST_STATUSES.REJECTED, decidedByStaffId, decisionNote, requestId, nonprofitId]
  );

  return result.rows[0];
}

export async function markAssistanceRequestPaid(client, requestId, nonprofitId) {
  const result = await client.query(
    `UPDATE assistance_requests
     SET status = $1,
         paid_at = NOW()
     WHERE id = $2 AND nonprofit_id = $3
     RETURNING ${REQUEST_COLUMNS}`,
    [REQUEST_STATUSES.PAID, requestId, nonprofitId]
  );

  return result.rows[0];
}

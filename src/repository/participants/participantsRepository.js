import { queryDatabase } from "../../configuration/database.js";

// All SQL queries for the `participants` table live here.
// Every query filters by `nonprofit_id` to guarantee tenant isolation.

export async function listParticipantsByNonprofit(nonprofitId) {
  const result = await queryDatabase(
    `SELECT id, nonprofit_id, full_name, email, created_at
     FROM participants
     WHERE nonprofit_id = $1
     ORDER BY id ASC`,
    [nonprofitId]
  );

  return result.rows;
}

export async function findParticipantByIdAndNonprofit(participantId, nonprofitId) {
  const result = await queryDatabase(
    `SELECT id, nonprofit_id, full_name, email, created_at
     FROM participants
     WHERE id = $1 AND nonprofit_id = $2`,
    [participantId, nonprofitId]
  );

  return result.rows[0] ?? null;
}

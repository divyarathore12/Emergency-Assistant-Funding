import { queryDatabase } from "../../configuration/database.js";

// All SQL queries for the `payments` table live here.

export async function findPaymentByRequestIdAndNonprofit(requestId, nonprofitId) {
  const result = await queryDatabase(
    `SELECT id, request_id, nonprofit_id, fund_id, recorded_by_staff_id,
            amount_cents, payment_note, paid_at
     FROM payments
     WHERE request_id = $1 AND nonprofit_id = $2`,
    [requestId, nonprofitId]
  );

  return result.rows[0] ?? null;
}

export async function insertPaymentRecord(client, {
  id,
  requestId,
  nonprofitId,
  fundId,
  recordedByStaffId,
  amountCents,
  paymentNote
}) {
  const result = await client.query(
    `INSERT INTO payments (
       id, request_id, nonprofit_id, fund_id, recorded_by_staff_id,
       amount_cents, payment_note
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, request_id, nonprofit_id, fund_id, recorded_by_staff_id,
               amount_cents, payment_note, paid_at`,
    [id, requestId, nonprofitId, fundId, recordedByStaffId, amountCents, paymentNote]
  );

  return result.rows[0];
}

import { queryDatabase } from "../../configuration/database.js";

// All SQL queries for the `funds` table live here.
// Functions taking `client` run inside a PostgreSQL transaction.

export async function listFundsByNonprofit(nonprofitId) {
  const result = await queryDatabase(
    `SELECT id, nonprofit_id, name, allocated_cents, committed_cents, paid_cents, created_at
     FROM funds
     WHERE nonprofit_id = $1
     ORDER BY id ASC`,
    [nonprofitId]
  );

  return result.rows;
}

export async function findFundByIdAndNonprofit(fundId, nonprofitId) {
  const result = await queryDatabase(
    `SELECT id, nonprofit_id, name, allocated_cents, committed_cents, paid_cents, created_at
     FROM funds
     WHERE id = $1 AND nonprofit_id = $2`,
    [fundId, nonprofitId]
  );

  return result.rows[0] ?? null;
}

// Locks the fund row until the current transaction commits or rolls back.
// This prevents two competing approvals from reading the same old balance and overspending.
export async function findFundByIdAndNonprofitForUpdate(client, fundId, nonprofitId) {
  const result = await client.query(
    `SELECT id, nonprofit_id, name, allocated_cents, committed_cents, paid_cents, created_at
     FROM funds
     WHERE id = $1 AND nonprofit_id = $2
     FOR UPDATE`,
    [fundId, nonprofitId]
  );

  return result.rows[0] ?? null;
}

// Reserves money on approval by increasing committed_cents (reducing available balance).
export async function addCommittedAmountToFund(client, fundId, nonprofitId, amountCents) {
  const result = await client.query(
    `UPDATE funds
     SET committed_cents = committed_cents + $1
     WHERE id = $2 AND nonprofit_id = $3
     RETURNING id, nonprofit_id, name, allocated_cents, committed_cents, paid_cents, created_at`,
    [amountCents, fundId, nonprofitId]
  );

  return result.rows[0] ?? null;
}

// Moves reserved money from committed_cents to paid_cents on payment.
// Total (committed + paid) stays the same, so available funding is NOT reduced a second time.
export async function moveFundAmountFromCommittedToPaid(client, fundId, nonprofitId, amountCents) {
  const result = await client.query(
    `UPDATE funds
     SET committed_cents = committed_cents - $1,
         paid_cents = paid_cents + $1
     WHERE id = $2 AND nonprofit_id = $3
     RETURNING id, nonprofit_id, name, allocated_cents, committed_cents, paid_cents, created_at`,
    [amountCents, fundId, nonprofitId]
  );

  return result.rows[0] ?? null;
}

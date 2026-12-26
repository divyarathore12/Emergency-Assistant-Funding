import { pathToFileURL } from "node:url";
import { closeDatabasePool, runInTransaction } from "../src/configuration/database.js";
import { logger } from "../src/logger.js";

// Separate, repeatable setup/reset command (never run automatically on server startup).
// Drops and recreates all tables, then inserts synthetic data for two nonprofits.

const DROP_TABLES_SQL = `
  DROP TABLE IF EXISTS payments;
  DROP TABLE IF EXISTS assistance_requests;
  DROP TABLE IF EXISTS funds;
  DROP TABLE IF EXISTS participants;
  DROP TABLE IF EXISTS staff_members;
  DROP TABLE IF EXISTS nonprofits;
`;

const CREATE_TABLES_SQL = `
  CREATE TABLE nonprofits (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE staff_members (
    id TEXT PRIMARY KEY,
    nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id),
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('case_worker', 'program_manager', 'finance_staff')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE participants (
    id TEXT PRIMARY KEY,
    nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id),
    full_name TEXT NOT NULL,
    email TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE funds (
    id TEXT PRIMARY KEY,
    nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id),
    name TEXT NOT NULL,
    allocated_cents BIGINT NOT NULL CHECK (allocated_cents > 0),
    committed_cents BIGINT NOT NULL DEFAULT 0 CHECK (committed_cents >= 0),
    paid_cents BIGINT NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
    -- Database-level safety net so committed + paid can never exceed allocated funding.
    CHECK (committed_cents + paid_cents <= allocated_cents),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE assistance_requests (
    id TEXT PRIMARY KEY,
    nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id),
    participant_id TEXT NOT NULL REFERENCES participants(id),
    fund_id TEXT NOT NULL REFERENCES funds(id),
    created_by_staff_id TEXT NOT NULL REFERENCES staff_members(id),
    purpose TEXT NOT NULL,
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    status TEXT NOT NULL CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Paid')),
    decided_by_staff_id TEXT REFERENCES staff_members(id),
    decision_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at TIMESTAMPTZ,
    paid_at TIMESTAMPTZ
  );

  CREATE TABLE payments (
    id TEXT PRIMARY KEY,
    -- UNIQUE constraint guarantees at most one payment row per request even under retries.
    request_id TEXT NOT NULL UNIQUE REFERENCES assistance_requests(id),
    nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id),
    fund_id TEXT NOT NULL REFERENCES funds(id),
    recorded_by_staff_id TEXT NOT NULL REFERENCES staff_members(id),
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    payment_note TEXT,
    paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX idx_staff_nonprofit ON staff_members(nonprofit_id);
  CREATE INDEX idx_participants_nonprofit ON participants(nonprofit_id);
  CREATE INDEX idx_funds_nonprofit ON funds(nonprofit_id);
  CREATE INDEX idx_requests_nonprofit_status ON assistance_requests(nonprofit_id, status);
`;

const SEED_NONPROFITS = [
  { id: "community_bridge", name: "Community Bridge" },
  { id: "harbor_aid", name: "Harbor Aid" }
];

const SEED_STAFF_MEMBERS = [
  // Community Bridge
  { id: "cb_case_worker_1", nonprofitId: "community_bridge", fullName: "Maya Patel", role: "case_worker" },
  { id: "cb_program_manager_1", nonprofitId: "community_bridge", fullName: "Jordan Brooks", role: "program_manager" },
  { id: "cb_finance_staff_1", nonprofitId: "community_bridge", fullName: "Elena Garcia", role: "finance_staff" },
  // Harbor Aid
  { id: "ha_case_worker_1", nonprofitId: "harbor_aid", fullName: "Liam Carter", role: "case_worker" },
  { id: "ha_program_manager_1", nonprofitId: "harbor_aid", fullName: "Hannah Kim", role: "program_manager" },
  { id: "ha_finance_staff_1", nonprofitId: "harbor_aid", fullName: "Noah Bennett", role: "finance_staff" }
];

const SEED_PARTICIPANTS = [
  // Community Bridge
  { id: "cb_participant_1", nonprofitId: "community_bridge", fullName: "Maria Lopez", email: "maria.lopez@example.org" },
  { id: "cb_participant_2", nonprofitId: "community_bridge", fullName: "David Chen", email: "david.chen@example.org" },
  // Harbor Aid
  { id: "ha_participant_1", nonprofitId: "harbor_aid", fullName: "Priya Nair", email: "priya.nair@example.org" },
  { id: "ha_participant_2", nonprofitId: "harbor_aid", fullName: "James Miller", email: "james.miller@example.org" }
];

const SEED_FUNDS = [
  // Community Bridge (rent fund matches the $10,000 example in the specification)
  { id: "cb_fund_rent", nonprofitId: "community_bridge", name: "Emergency Rent Relief", allocatedCents: 1_000_000 },
  { id: "cb_fund_utilities", nonprofitId: "community_bridge", name: "Utility Assistance", allocatedCents: 500_000 },
  { id: "cb_fund_transit", nonprofitId: "community_bridge", name: "Rapid Transit Support", allocatedCents: 100_000 },
  // Harbor Aid
  { id: "ha_fund_housing", nonprofitId: "harbor_aid", name: "Safe Housing Fund", allocatedCents: 800_000 },
  { id: "ha_fund_transport", nonprofitId: "harbor_aid", name: "Commuter Relief Fund", allocatedCents: 250_000 }
];

export async function resetAndSeedDatabase() {
  await runInTransaction(async (client) => {
    await client.query(DROP_TABLES_SQL);
    await client.query(CREATE_TABLES_SQL);

    for (const nonprofit of SEED_NONPROFITS) {
      await client.query(
        "INSERT INTO nonprofits (id, name) VALUES ($1, $2)",
        [nonprofit.id, nonprofit.name]
      );
    }

    for (const staff of SEED_STAFF_MEMBERS) {
      await client.query(
        "INSERT INTO staff_members (id, nonprofit_id, full_name, role) VALUES ($1, $2, $3, $4)",
        [staff.id, staff.nonprofitId, staff.fullName, staff.role]
      );
    }

    for (const participant of SEED_PARTICIPANTS) {
      await client.query(
        "INSERT INTO participants (id, nonprofit_id, full_name, email) VALUES ($1, $2, $3, $4)",
        [participant.id, participant.nonprofitId, participant.fullName, participant.email]
      );
    }

    for (const fund of SEED_FUNDS) {
      await client.query(
        "INSERT INTO funds (id, nonprofit_id, name, allocated_cents) VALUES ($1, $2, $3, $4)",
        [fund.id, fund.nonprofitId, fund.name, fund.allocatedCents]
      );
    }
  });
}

// Run only when executed directly (`npm run setup:database`), not when imported by tests.
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  try {
    await resetAndSeedDatabase();
    logger.info("Database reset and seeded successfully.", {
      nonprofits: SEED_NONPROFITS.length,
      staffMembers: SEED_STAFF_MEMBERS.length,
      participants: SEED_PARTICIPANTS.length,
      funds: SEED_FUNDS.length
    });
  } catch (error) {
    logger.error("Database setup failed.", { message: error.message });
    process.exitCode = 1;
  } finally {
    await closeDatabasePool();
  }
}

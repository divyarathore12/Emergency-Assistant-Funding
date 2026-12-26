# Bonterra Emergency Assistance Funding — MCP Server

Headless Node.js MCP server (over `stdio`) for managing nonprofit emergency assistance requests, approvals, simulated payments, and grant fund balances in PostgreSQL.

## Prerequisites
- **Node.js** `>= 20` (developed and verified on `v24.15.0`)
- **PostgreSQL** running locally (developed and verified on PostgreSQL `18`) with an empty database named `bonterra_assistance`

## Exact Setup, Run, Demo & Test Commands

1. **Install pinned dependencies:**
   ```powershell
   npm install
   ```

2. **Create `.env` from the template** and set your local PostgreSQL password:
   ```powershell
   Copy-Item .env.example .env
   ```
   Variables: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `STAFF_ID`.

3. **Reset and seed the database** (separate from server startup; safe to re-run anytime):
   ```powershell
   npm run setup:database
   ```

4. **Run the automated test suite** (service rules, exact cent math, concurrency race test, and MCP `stdio` end-to-end test):
   ```powershell
   npm test
   ```

5. **Run the reproducible MCP client demo** (discovers tools, creates → approves → pays a `$300.00` request, prints final summary):
   ```powershell
   npm run demo
   ```

6. **Start the MCP server over `stdio`** (logs go strictly to `stderr`):
   ```powershell
   npm start
   ```

## Example MCP Client Configuration

Example entry for an MCP client (such as Claude Desktop or Cursor) launching the server as the Community Bridge case worker:

```json
{
  "mcpServers": {
    "bonterra-assistance-case-worker": {
      "command": "node",
      "args": [
        "--env-file-if-exists=.env",
        "c:/Users/adi1s/PROJECTS/Bonterra/src/server.js"
      ],
      "env": {
        "STAFF_ID": "cb_case_worker_1"
      }
    }
  }
}
```

## Seeded Fixture Identities

| Nonprofit | Staff ID | Role | Name |
| --- | --- | --- | --- |
| `community_bridge` | `cb_case_worker_1` | `case_worker` | Maya Patel |
| `community_bridge` | `cb_program_manager_1` | `program_manager` | Jordan Brooks |
| `community_bridge` | `cb_finance_staff_1` | `finance_staff` | Elena Garcia |
| `harbor_aid` | `ha_case_worker_1` | `case_worker` | Liam Carter |
| `harbor_aid` | `ha_program_manager_1` | `program_manager` | Hannah Kim |
| `harbor_aid` | `ha_finance_staff_1` | `finance_staff` | Noah Bennett |

### Seeded Funds & Participants
- **Community Bridge:** `cb_fund_rent` (`$10,000.00`), `cb_fund_utilities` (`$5,000.00`), `cb_fund_transit` (`$1,000.00`); participants `cb_participant_1`, `cb_participant_2`.
- **Harbor Aid:** `ha_fund_housing` (`$8,000.00`), `ha_fund_transport` (`$2,500.00`); participants `ha_participant_1`, `ha_participant_2`.

## Project Structure

```text
Bonterra/
├── docs/
│   ├── specification.md         # Specification written before coding + revision log
│   └── submissionSummary.md     # Requirement traceability, test results, AI workflow, time/limits
├── scripts/
│   ├── setupDatabase.js         # Repeatable schema creation + seed command
│   └── runDemo.js               # Reproducible MCP client demo across all 3 roles
├── src/
│   ├── authentication/
│   │   └── authentication.js    # Server-side STAFF_ID resolution & role checks
│   ├── configuration/
│   │   ├── constants.js         # Shared roles, statuses, and max amount constants
│   │   └── database.js          # PostgreSQL pool & transaction helper
│   ├── helpers/
│   │   ├── applicationError.js  # Custom error class & error code constants
│   │   └── moneyHelpers.js      # Exact integer-cent USD parsing & formatting
│   ├── mcp/
│   │   └── mcpTools.js          # 9 discoverable MCP tools + Zod schemas
│   ├── repository/              # Table-wise plain `pg` SQL queries (nonprofit-scoped)
│   │   ├── assistanceRequests/
│   │   ├── funds/
│   │   ├── participants/
│   │   ├── payments/
│   │   └── staffMembers/
│   ├── services/
│   │   └── assistanceService.js # Business rules, validation & row-locked transactions
│   ├── logger.js                # stderr-only structured JSON logger
│   └── server.js                # stdio MCP server entry point
└── tests/
    ├── assistanceService.test.js
    └── mcpEndToEnd.test.js
```

## Documentation
- **[docs/specification.md](docs/specification.md)** — Requirements, state machine, data model, MCP tool contracts, permissions, acceptance criteria, production OAuth design, open questions, and revisions.
- **[docs/submissionSummary.md](docs/submissionSummary.md)** — Requirement-to-implementation-to-test matrix, concurrency explanation, actual test/demo results, AI workflow evidence, time spent, limitations, and next priorities.

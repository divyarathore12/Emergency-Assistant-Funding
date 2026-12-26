# Submission Summary — Bonterra Emergency Assistance MCP Server

## 1. Requirement-to-Implementation-to-Test Mapping

| Requirement | Implementation | Test(s) | Status |
| --- | --- | --- | --- |
| `REQ-01` Discoverable MCP tools over `stdio` | `src/mcp/mcpTools.js`, `src/server.js` | `tests/mcpEndToEnd.test.js` (`listTools` + full workflow), `npm run demo` | Pass |
| `REQ-02` Input validation, output schemas, structured errors | `src/mcp/mcpTools.js`, `src/services/assistanceService.js`, `src/helpers/applicationError.js` | `tests/assistanceService.test.js` (`REQ-02/10/15`), `tests/mcpEndToEnd.test.js` | Pass |
| `REQ-03` PostgreSQL persistence & separate reset command | `src/configuration/database.js`, `scripts/setupDatabase.js` | Executed via `npm run setup:database` and `beforeEach`/`before` hooks in both test files | Pass |
| `REQ-04` Synthetic seed data for 2 nonprofits | `scripts/setupDatabase.js` (`SEED_*` constants) | `tests/assistanceService.test.js` (`REQ-14/15` verifies both tenants exist and are isolated) | Pass |
| `REQ-05` Requests start as `Pending`, no reservation | `src/services/assistanceService.js` (`createAssistanceRequest`), `src/repository/assistanceRequests/assistanceRequestsRepository.js` | `tests/assistanceService.test.js` (`REQ-05/07/09/10`) | Pass |
| `REQ-06` Allowed transitions only, immutable requests | `src/services/assistanceService.js` (`approve`/`reject`/`recordPayment`) | `tests/assistanceService.test.js` (`REQ-06/09/15`) | Pass |
| `REQ-07` Atomic approval & full reservation | `src/services/assistanceService.js` (`approveAssistanceRequest`), `src/repository/funds/fundsRepository.js` | `tests/assistanceService.test.js` (`REQ-05/07/09/10`, `REQ-07/15`) | Pass |
| `REQ-08` Rejecting `Pending` leaves funding unchanged | `src/services/assistanceService.js` (`rejectAssistanceRequest`) | `tests/assistanceService.test.js` (`REQ-08`) | Pass |
| `REQ-09` Single-time full payment, committed → paid | `src/services/assistanceService.js` (`recordAssistancePayment`), `src/repository/payments/paymentsRepository.js`, `UNIQUE (request_id)` | `tests/assistanceService.test.js` (`REQ-05/07/09/10`, `REQ-06/09/15`), `tests/mcpEndToEnd.test.js` | Pass |
| `REQ-10` Positive USD exact integer-cent math | `src/helpers/moneyHelpers.js`, `BIGINT` columns in `scripts/setupDatabase.js` | `tests/assistanceService.test.js` (`REQ-10`, `REQ-02/10/15`) | Pass |
| `REQ-11` Atomic protection against competing approvals | `SELECT ... FOR UPDATE` in `fundsRepository.js` & `assistanceRequestsRepository.js`, `runInTransaction`, `CHECK` constraint | `tests/assistanceService.test.js` (`REQ-11` using `Promise.allSettled`) | Pass |
| `REQ-12` Server-side `STAFF_ID`, reject missing/unknown | `src/authentication/authentication.js`, `src/repository/staffMembers/staffMembersRepository.js` | `tests/assistanceService.test.js` (`REQ-12`), `tests/mcpEndToEnd.test.js` | Pass |
| `REQ-13` Role-based permissions | `requireStaffRole` in `src/authentication/authentication.js`, called in `src/services/assistanceService.js` | `tests/assistanceService.test.js` (`REQ-13/15`), `tests/mcpEndToEnd.test.js` | Pass |
| `REQ-14` Nonprofit tenant boundaries | `WHERE nonprofit_id = $...` in every repository query; no tenant/role args in MCP schemas | `tests/assistanceService.test.js` (`REQ-14/15`), `tests/mcpEndToEnd.test.js` | Pass |
| `REQ-15` Invalid/unauthorized calls leave state unchanged | Validation/auth before writes + transaction rollback on errors | `tests/assistanceService.test.js` (`REQ-07/15`, `REQ-06/09/15`, `REQ-13/15`, `REQ-14/15`, `REQ-02/10/15`) | Pass |
| `REQ-16` Logs strictly on `stderr`, clean `stdout` | `src/logger.js` (`process.stderr.write`) | `tests/mcpEndToEnd.test.js` (JSON-RPC over stdio succeeds with `stderr: "pipe"`), `npm run demo` | Pass |

---

## 2. How Competing Approvals Are Handled & Verified

Transactions (`BEGIN` / `COMMIT`) alone do **not** prevent race conditions under PostgreSQL's default `READ COMMITTED` isolation level. We combine three layers:

1. **Row-level locking (`SELECT ... FOR UPDATE`):** Inside `runInTransaction()`, `approveAssistanceRequest()` locks the request row (`assistanceRequestsRepository.js:77`) and then locks the fund row (`fundsRepository.js:31`). If two approvals run simultaneously for the same fund, PostgreSQL blocks the second transaction until the first commits or rolls back, so the second always reads the fresh `available_cents` balance.
2. **Consistent lock order & atomicity:** Both `approveAssistanceRequest()` and `recordAssistancePayment()` lock `assistance_requests` first and `funds` second (preventing deadlocks), keeping the balance check and both updates inside one atomic transaction.
3. **Database constraints:** `CHECK (committed_cents + paid_cents <= allocated_cents)` on `funds` and `UNIQUE (request_id)` on `payments` act as last-resort guardrails.

**Verification:** `REQ-11` in `tests/assistanceService.test.js` creates two `Pending` `$600.00` requests against `cb_fund_transit` (`$1,000.00` allocated) and calls `approveAssistanceRequest` for both simultaneously with `Promise.allSettled`. Exactly **1** succeeds (`$600.00` committed, `$400.00` available) and **1** rejects with `INSUFFICIENT_FUNDS`.

---

## 3. Actual Verification Results

### Automated Tests (`npm test`)
```text
tests 11 | suites 2 | pass 11 | fail 0 | cancelled 0 | skipped 0 | duration_ms 13597.569
```
- `Emergency Assistance Service`: 10/10 passed (`1328.36ms`)
- `MCP Server End-to-End (stdio)`: 1/1 passed (`11596.57ms`)

### Demo Script (`npm run demo`)
```text
0. Resetting and seeding PostgreSQL database...
1. Connecting as Case Worker (cb_case_worker_1)...
   Discovered MCP tools: list_participants, list_funds, get_funding_summary, list_requests, get_request, create_assistance_request, approve_request, reject_request, record_payment
   Created request req_662ba1bd-8894-4c84-8e30-12c776af6987: status=Pending, amount=$300.00
2. Connecting as Program Manager (cb_program_manager_1)...
   Approved request req_662ba1bd-8894-4c84-8e30-12c776af6987: status=Approved | fund committed=$300.00, available=$9,700.00
3. Connecting as Finance Staff (cb_finance_staff_1)...
   Recorded payment pay_9a4e2b48-243d-4cb3-9327-abc0796e1e68 for req_662ba1bd-8894-4c84-8e30-12c776af6987: status=Paid, amount=$300.00
4. Final Funding Summary (cb_fund_rent):
   Allocated: $10,000.00 | Committed: $0.00 | Paid: $300.00 | Available: $9,700.00
Demo completed successfully.
```

---

## 4. AI-Assisted Workflow Examples

1. **Requirements Analysis & Specification:**
   - *Context:* Translating the 5-page business case into `docs/specification.md` before writing code, while deciding on PostgreSQL and keeping scope strictly headless (no React UI, no LLM agent).
   - *Suggestion / Change:* Produced requirement IDs (`REQ-01`–`REQ-16`), exact state machine, integer-cent schema, tool contracts, and production OAuth design.
   - *Independent Check:* Reviewed each rule line by line against the PDF requirements (including `$10,000` / `$300` math and single-language scope) and documented revisions in Section 10.
2. **Implementation Planning & Simplification:**
   - *Context:* Initial helper included a custom 35-line `.env` parser and wrapper functions in `configuration.js`, and placed all SQL inside the service layer.
   - *Correction / Change:* Developer pushed back on unnecessary wrappers and asked for clearer structure. Replaced custom `.env` parsing with Node 24's built-in `--env-file-if-exists=.env` + `src/configuration/constants.js`, switched to separate `DB_HOST`/`DB_PORT`/`DB_USER`/`DB_PASSWORD`/`DB_NAME` variables, and moved all SQL into table-wise folders inside `src/repository/`.
   - *Independent Check:* Verified `setup:database` connected to local PostgreSQL 18 and seeded all 6 tables cleanly, and verified `node --check` on every file.
3. **Debugging & Concurrency Verification:**
   - *Context:* Reviewing `runInTransaction()` in `database.js`, developer questioned how a transaction alone prevents concurrent overspending.
   - *Resulting Clarification & Verification:* Traced the exact `SELECT ... FOR UPDATE` locks in `fundsRepository.js:31` and `assistanceRequestsRepository.js:77` plus DB `CHECK` constraints, then verified with a live `Promise.allSettled` race test (`REQ-11`) against PostgreSQL 18 and a real `stdio` MCP end-to-end test (`tests/mcpEndToEnd.test.js`).

---

## 5. Time Spent, Known Limitations & Next Priorities

- **Actual Time Spent:** ~1.5 hours active work (well within the 3-hour limit, including specification, iteration, implementation, and verification).
- **Known Limitations / Deferred Work:**
  - Uses local `STAFF_ID` environment variable instead of OAuth/JWT HTTP authentication (production design documented in `docs/specification.md` Section 8).
  - Dev and tests share one database (`bonterra_assistance`), requiring `--test-concurrency=1` and resetting seeded state during tests.
  - No audit log table for failed/unauthorized attempts, no pagination on `list_requests`, no schema migration tool (full drop/recreate reset only), and no duplicate-request idempotency key on `create_assistance_request`.
  - Unrun manual checks: not tested live inside Claude Desktop / Cursor UI (verified programmatically using `@modelcontextprotocol/sdk`'s `StdioClientTransport` client).
- **Next Priorities for Production:**
  1. Add an HTTP transport with OAuth 2.1 / OIDC JWT validation and DB-backed tenant memberships.
  2. Add versioned migrations (e.g., `node-pg-migrate` or Prisma/Sequelize if schema grows) and a separate CI test database.
  3. Add an immutable `audit_events` table, pagination, and optional idempotency keys on `create_assistance_request`.

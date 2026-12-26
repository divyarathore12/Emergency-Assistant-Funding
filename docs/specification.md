# Emergency Assistance Funding MCP Server — Specification

**Version:** 1.0 (Initial specification, written before implementation)  
**Project:** Community Bridge — Emergency Assistance Funding (Bonterra Engineering Take-Home)  
**Stack:** Node.js (JavaScript, ESM), `@modelcontextprotocol/sdk`, `zod`, PostgreSQL (`pg`), `node --test`

---

## 1. Requirements

### 1.1 Users & Roles
Each nonprofit has three staff roles. Every staff identity belongs to exactly one nonprofit.
- **Case Worker (`case_worker`):** Views nonprofit records/summaries and submits new emergency assistance requests for existing participants.
- **Program Manager (`program_manager`):** Views nonprofit records/summaries and approves or rejects `Pending` requests.
- **Finance Staff (`finance_staff`):** Views nonprofit records/summaries and records simulated payments against `Approved` requests.

### 1.2 Core Workflows
1. **Lookup:** Any staff role lists participants, funds, requests, or funding summaries scoped to their nonprofit.
2. **Submit Request:** A case worker submits a request specifying an existing participant, an existing fund, a positive USD amount, and a purpose (e.g., rent, utilities, transportation). Request starts as `Pending` with no funds reserved.
3. **Approve or Reject:** A program manager reviews a `Pending` request and either approves it (atomically reserving the full amount) or rejects it (no budget change).
4. **Record Payment:** Finance staff records a simulated full payment against an `Approved` request, moving the amount from `committed` to `paid` without reducing `available` a second time.

### 1.3 Goals
- Replace spreadsheet tracking with a headless MCP server using `stdio` transport and persistent PostgreSQL storage.
- Enforce exact cent-level USD arithmetic, atomic budget reservation, single-time payments, role permissions, and strict nonprofit data isolation.
- Provide repeatable database setup/reset separate from normal server startup, automated tests (including concurrency and MCP end-to-end tests), and a reproducible MCP client demo script.

### 1.4 Non-Goals (Out of Scope)
- Frontend / UI development.
- Real banking or payment-provider integration.
- OAuth / production identity infrastructure (designed in Section 8, not implemented).
- Remote hosting or cloud deployment.
- Custom AI agent or hosted LLM integration.
- MCP resources and prompts (tools only).
- Participant intake, grant applications, request editing, partial payments, cancellations, refunds, or external payment failures.

### 1.5 Requirement IDs

| ID | Requirement |
| --- | --- |
| `REQ-01` | Expose discoverable MCP tools over `stdio` for participant/fund lookup, request creation, approval/rejection, payment recording, request retrieval, and funding summaries. |
| `REQ-02` | Validate all tool inputs, define output schemas, and return structured results/errors. |
| `REQ-03` | Persist data in PostgreSQL with a repeatable setup/reset command (`npm run setup:database`) separate from normal server startup (`npm start`). |
| `REQ-04` | Seed synthetic data for two nonprofits (`Community Bridge` and `Harbor Aid`), each with participants, funds, and one fixture staff member per role. |
| `REQ-05` | New assistance requests must start in `Pending` status and must **not** reserve funding. |
| `REQ-06` | Only these transitions are allowed: `Pending -> Approved`, `Pending -> Rejected`, `Approved -> Paid`. Requests cannot be edited after submission. |
| `REQ-07` | Approving a `Pending` request atomically reserves the full requested amount against the selected fund only if available funding is sufficient. |
| `REQ-08` | Rejecting a `Pending` request changes status to `Rejected` and leaves funding unchanged. |
| `REQ-09` | Recording a payment pays the full approved amount, succeeds only once per request, and moves the amount from `committed` to `paid` without reducing `available` again. |
| `REQ-10` | All monetary amounts must be positive, single-currency USD values handled with exact integer-cent arithmetic (no floating-point calculations). |
| `REQ-11` | Competing concurrent approvals against the same fund must be serialized atomically so the fund can never be overspent. |
| `REQ-12` | Resolve caller identity strictly on the server from the trusted `STAFF_ID` environment variable; reject missing or unknown identities. |
| `REQ-13` | Enforce role permissions: all roles can read; only `case_worker` creates; only `program_manager` approves/rejects; only `finance_staff` records payments. |
| `REQ-14` | Enforce nonprofit tenant boundaries: staff can only read or modify records belonging to their own nonprofit. Tool arguments, prompts, and stored text cannot grant extra permissions. |
| `REQ-15` | Invalid or unauthorized actions must leave all database state unchanged. |
| `REQ-16` | Keep application logs strictly on `stderr`, never mixed into MCP `stdout` protocol output. |

### 1.6 Key Assumptions
- One currency (`USD`) and simulated internal payments only; no external reference reconciliation is needed.
- Every fixture staff member belongs to exactly one nonprofit and holds exactly one role.
- Funding allocations are fixed during normal runtime (changed only by resetting/re-seeding).
- Each client invocation or demo step sets `STAFF_ID` to a trusted fixture identity via environment configuration.

---

## 2. Business Behavior

### 2.1 Request State Machine

```text
                ┌── approve_request ──► Approved ── record_payment ──► Paid
  (submit)      │
   Pending ─────┤
                └── reject_request  ──► Rejected
```

- Terminal states: `Rejected` and `Paid`.
- Forbidden transitions (always return `INVALID_STATE_TRANSITION` with no state change):
  - `Approved -> Approved`, `Approved -> Rejected`
  - `Rejected -> Approved`, `Rejected -> Rejected`, `Rejected -> Paid`
  - `Paid -> Approved`, `Paid -> Rejected`, `Paid -> Paid`
  - `Pending -> Paid`

### 2.2 Budget Calculations
For each fund (all values stored as `BIGINT` integer cents):
- `allocated_cents`: fixed total grant allocation (`> 0`).
- `committed_cents`: sum of amounts for `Approved` (not yet paid) requests (`>= 0`).
- `paid_cents`: sum of amounts for `Paid` requests (`>= 0`).
- `available_cents = allocated_cents - committed_cents - paid_cents` (must always be `>= 0`).

**Worked example (`$10,000.00` fund, `$300.00` request):**
1. Initial: `allocated = 1000000` (`$10,000.00`), `committed = 0`, `paid = 0`, `available = 1000000` (`$10,000.00`).
2. After `create_assistance_request` (`$300.00`): status `Pending`; fund unchanged (`available = $10,000.00`).
3. After `approve_request`: status `Approved`; `committed = 30000` (`$300.00`), `paid = 0`, `available = 970000` (`$9,700.00`).
4. After `record_payment`: status `Paid`; `committed = 0` (`$0.00`), `paid = 30000` (`$300.00`), `available = 970000` (`$9,700.00`).

### 2.3 Validation Rules
- `amountDollars`: required string or number parsed strictly into exact cents matching `/^\d+(\.\d{1,2})?$/` (converted without float arithmetic). Reject `<= 0`, more than 2 decimal places (e.g., `"10.123"`), `NaN`, `Infinity`, negative values, or strings with currency junk. Maximum allowed single request: `$10,000,000.00` (`1_000_000_000` cents) to stay well within safe JS integer range.
- `purpose`: trimmed non-empty string, 3 to 500 characters.
- `decisionNote` / `paymentNote`: optional trimmed string, up to 500 characters.
- `participantId`, `fundId`, `requestId`: required non-empty trimmed strings matching seeded/generated IDs.
- All entity lookups verify existence **within the caller's `nonprofit_id`**. Records belonging to another nonprofit return `NOT_FOUND` (avoiding leaking whether an ID exists in another tenant).

### 2.4 Atomicity, Concurrency & Retry Behavior
- **Approval (`approve_request`):** Runs inside a single PostgreSQL transaction:
  1. Lock the request row (`SELECT ... FROM assistance_requests WHERE id = $1 AND nonprofit_id = $2 FOR UPDATE`).
  2. Verify status is `Pending` (else rollback and return `INVALID_STATE_TRANSITION`).
  3. Lock the fund row (`SELECT ... FROM funds WHERE id = $1 AND nonprofit_id = $2 FOR UPDATE`).
  4. Check `available_cents >= amount_cents` (else rollback and return `INSUFFICIENT_FUNDS`).
  5. Update `funds.committed_cents = committed_cents + amount_cents`.
  6. Update `assistance_requests.status = 'Approved'`, `decided_by_staff_id`, `decision_note`, `decided_at = NOW()`.
  7. `COMMIT`.
  Because PostgreSQL serializes `FOR UPDATE` row locks on the same `funds` row, two competing approvals see each other's committed update before checking `available_cents`. A database `CHECK (committed_cents + paid_cents <= allocated_cents)` acts as a second safety net.
- **Payment (`record_payment`):** Runs inside a single PostgreSQL transaction:
  1. Lock the request row (`FOR UPDATE`).
  2. If status is `Paid` → rollback and return `DUPLICATE_PAYMENT` (retry-safe: no second deduction or duplicate row).
  3. If status is not `Approved` → rollback and return `INVALID_STATE_TRANSITION`.
  4. Lock the fund row (`FOR UPDATE`).
  5. Verify `committed_cents >= amount_cents`.
  6. Move funds: `committed_cents = committed_cents - amount_cents`, `paid_cents = paid_cents + amount_cents`.
  7. Insert into `payments` (protected by `UNIQUE (request_id)` constraint).
  8. Update `assistance_requests.status = 'Paid'`, `paid_at = NOW()`.
  9. `COMMIT`.
- **Retries:** Repeating an approval returns `INVALID_STATE_TRANSITION`. Repeating a payment returns `DUPLICATE_PAYMENT`. Repeating a rejection returns `INVALID_STATE_TRANSITION`. None of these mutate data.

---

## 3. Data Model (PostgreSQL)

All tables use `nonprofit_id` directly for explicit tenant ownership and simple, auditable queries. All money columns use `BIGINT` storing integer cents (returned to clients as both exact integer cents and formatted USD strings like `"$300.00"`).

### 3.1 Entities & Relationships
- `nonprofits` (1) ── (N) `staff_members`
- `nonprofits` (1) ── (N) `participants`
- `nonprofits` (1) ── (N) `funds`
- `nonprofits` (1) ── (N) `assistance_requests`
- `participants` (1) ── (N) `assistance_requests`
- `funds` (1) ── (N) `assistance_requests`
- `assistance_requests` (1) ── (0..1) `payments`

### 3.2 Schema Summary

| Table | Key Columns & Constraints |
| --- | --- |
| `nonprofits` | `id TEXT PK`, `name TEXT NOT NULL`, `created_at TIMESTAMPTZ` |
| `staff_members` | `id TEXT PK`, `nonprofit_id TEXT FK -> nonprofits`, `full_name TEXT NOT NULL`, `role TEXT CHECK (role IN ('case_worker','program_manager','finance_staff'))`, `created_at TIMESTAMPTZ` |
| `participants` | `id TEXT PK`, `nonprofit_id TEXT FK -> nonprofits`, `full_name TEXT NOT NULL`, `email TEXT`, `created_at TIMESTAMPTZ` |
| `funds` | `id TEXT PK`, `nonprofit_id TEXT FK -> nonprofits`, `name TEXT NOT NULL`, `allocated_cents BIGINT CHECK (> 0)`, `committed_cents BIGINT DEFAULT 0 CHECK (>= 0)`, `paid_cents BIGINT DEFAULT 0 CHECK (>= 0)`, `CHECK (committed_cents + paid_cents <= allocated_cents)`, `created_at TIMESTAMPTZ` |
| `assistance_requests` | `id TEXT PK`, `nonprofit_id TEXT FK -> nonprofits`, `participant_id TEXT FK -> participants`, `fund_id TEXT FK -> funds`, `created_by_staff_id TEXT FK -> staff_members`, `purpose TEXT NOT NULL`, `amount_cents BIGINT CHECK (> 0)`, `status TEXT CHECK (status IN ('Pending','Approved','Rejected','Paid'))`, `decided_by_staff_id TEXT NULL FK -> staff_members`, `decision_note TEXT NULL`, `created_at TIMESTAMPTZ`, `decided_at TIMESTAMPTZ NULL`, `paid_at TIMESTAMPTZ NULL` |
| `payments` | `id TEXT PK`, `request_id TEXT NOT NULL UNIQUE FK -> assistance_requests`, `nonprofit_id TEXT FK -> nonprofits`, `fund_id TEXT FK -> funds`, `recorded_by_staff_id TEXT FK -> staff_members`, `amount_cents BIGINT CHECK (> 0)`, `payment_note TEXT NULL`, `paid_at TIMESTAMPTZ` |

*(No triggers or complex ORMs — explicit SQL in transactions keeps every balance change easy to trace.)*

### 3.3 Exact Monetary Arithmetic Strategy
- Database stores `BIGINT` cents (`$300.00` = `30000`).
- `src/moneyHelpers.js` converts input strings/numbers into integer cents using string splitting (never `parseFloat(value) * 100`, which causes bugs like `19.99 * 100 = 1998.9999999999998`).
- PostgreSQL returns `BIGINT` as strings in `node-pg`; `database.js` / service helpers convert them safely with `Number()` after checking `Number.isSafeInteger`.
- Formatting converts integer cents back to `"$10,000.00"` using integer division and modulo.

---

## 4. MCP Interface

Transport: `stdio`. Every tool returns MCP `structuredContent` matching its output schema plus a JSON text fallback in `content` for client compatibility.

### 4.1 Tool Catalog

| Tool Name | Allowed Roles | Description | Side Effect |
| --- | --- | --- | --- |
| `list_participants` | All 3 | Lists participants belonging to the caller's nonprofit. | Read-only |
| `list_funds` | All 3 | Lists funds with allocation, committed, paid, and available balances for the caller's nonprofit. | Read-only |
| `get_funding_summary` | All 3 | Returns totals and per-fund balances for one fund (if `fundId` provided) or all funds in the caller's nonprofit. | Read-only |
| `list_requests` | All 3 | Lists assistance requests in the caller's nonprofit with optional `status`, `fundId`, or `participantId` filters. | Read-only |
| `get_request` | All 3 | Returns one assistance request (and its payment record if `Paid`) within the caller's nonprofit. | Read-only |
| `create_assistance_request` | `case_worker` | Creates a new `Pending` request for an existing participant and fund. Does not reserve funds. | Inserts `assistance_requests` row |
| `approve_request` | `program_manager` | Atomically transitions a `Pending` request to `Approved` and reserves its full amount. | Updates request + fund |
| `reject_request` | `program_manager` | Transitions a `Pending` request to `Rejected` without modifying fund balances. | Updates request |
| `record_payment` | `finance_staff` | Atomically transitions an `Approved` request to `Paid`, moves committed to paid, and inserts a payment row. | Updates request + fund, inserts `payments` row |

### 4.2 Core Tool Input & Output Shapes

- **Money object** (reused across outputs):
  `{ amountCents: number, amountFormatted: string }` (or flat fields `allocatedCents`, `allocatedFormatted`, etc., for easy reading).
- **`list_participants`**: input `{}` → output `{ nonprofitId, participants: [{ id, fullName, email }] }`.
- **`list_funds`**: input `{}` → output `{ nonprofitId, funds: [FundSummary] }`.
- **`get_funding_summary`**: input `{ fundId?: string }` → output `{ nonprofitId, totals: { allocatedCents, allocatedFormatted, committedCents, committedFormatted, paidCents, paidFormatted, availableCents, availableFormatted }, funds: [FundSummary] }`.
  - `FundSummary`: `{ id, name, nonprofitId, allocatedCents, allocatedFormatted, committedCents, committedFormatted, paidCents, paidFormatted, availableCents, availableFormatted }`.
- **`list_requests`**: input `{ status?: "Pending"|"Approved"|"Rejected"|"Paid", fundId?: string, participantId?: string }` → output `{ nonprofitId, requests: [RequestRecord] }`.
- **`get_request`**: input `{ requestId: string }` → output `{ request: RequestRecord, payment: PaymentRecord | null }`.
- **`create_assistance_request`**: input `{ participantId: string, fundId: string, amountDollars: string | number, purpose: string }` → output `{ request: RequestRecord }`.
- **`approve_request`**: input `{ requestId: string, decisionNote?: string }` → output `{ request: RequestRecord, fund: FundSummary }`.
- **`reject_request`**: input `{ requestId: string, decisionNote?: string }` → output `{ request: RequestRecord }`.
- **`record_payment`**: input `{ requestId: string, paymentNote?: string }` → output `{ request: RequestRecord, payment: PaymentRecord, fund: FundSummary }`.

*No tool accepts `staffId`, `role`, or `nonprofitId` as input.*

### 4.3 Structured Error Behavior
Failed tool calls return MCP `isError: true` with structured JSON:
```json
{
  "error": {
    "code": "INSUFFICIENT_FUNDS",
    "message": "Available funding ($200.00) is less than requested amount ($300.00)."
  }
}
```
Error codes: `MISSING_IDENTITY`, `UNKNOWN_IDENTITY`, `FORBIDDEN_ROLE`, `INVALID_INPUT`, `NOT_FOUND`, `INVALID_STATE_TRANSITION`, `INSUFFICIENT_FUNDS`, `DUPLICATE_PAYMENT`, `DATABASE_ERROR`.

---

## 5. Permissions & Tenant Isolation

- **Trusted Identity Source:** Server reads `process.env.STAFF_ID` at call/startup time and queries `staff_members` to resolve `{ id, nonprofitId, fullName, role }`.
- **Rejection:** If `STAFF_ID` is missing/blank → `MISSING_IDENTITY`. If not found in `staff_members` → `UNKNOWN_IDENTITY`.
- **No Privilege Escalation:** Tool arguments, prompt text, purposes, or notes are never inspected for roles or tenant IDs.
- **Tenant Isolation:** Every SQL query filters by `nonprofit_id = $caller.nonprofitId`. Requesting an ID that belongs to another nonprofit returns `NOT_FOUND`.
- **Role Matrix:**

| Action | `case_worker` | `program_manager` | `finance_staff` |
| --- | :---: | :---: | :---: |
| Read tools (`list_*`, `get_*`) | Yes | Yes | Yes |
| `create_assistance_request` | Yes | No | No |
| `approve_request` / `reject_request` | No | Yes | No |
| `record_payment` | No | No | Yes |

---

## 6. Acceptance Criteria

1. **Happy path & exact math (`REQ-05`, `REQ-07`, `REQ-09`, `REQ-10`):** Given a `$10,000.00` fund, creating a `$300.00` request leaves `$10,000.00` available; approving leaves `$300.00` committed and `$9,700.00` available; paying leaves `$300.00` paid, `$0.00` committed, and `$9,700.00` available.
2. **Rejection (`REQ-08`):** Rejecting a `Pending` request marks it `Rejected` and leaves `committed`, `paid`, and `available` unchanged.
3. **Insufficient funds (`REQ-07`, `REQ-15`):** Approving a `$500.00` request against a fund with `$400.00` available fails with `INSUFFICIENT_FUNDS`; request stays `Pending` and fund is unchanged.
4. **Repeated approval (`REQ-06`, `REQ-15`):** Approving an already `Approved` request fails with `INVALID_STATE_TRANSITION`; `committed` does not double.
5. **Payment retry (`REQ-09`, `REQ-15`):** Calling `record_payment` twice on the same `Approved` request succeeds the first time and fails the second time with `DUPLICATE_PAYMENT`; `paid` does not double and only one row exists in `payments`.
6. **Concurrent competing approvals (`REQ-11`):** Two `Pending` requests for `$600.00` each against a fund with `$1,000.00` available are approved simultaneously with `Promise.all`. Exactly one succeeds (`Approved`, `$600.00` committed, `$400.00` available) and the other fails with `INSUFFICIENT_FUNDS` (remains `Pending`).
7. **Role restriction (`REQ-13`, `REQ-15`):** A `case_worker` calling `approve_request`, a `program_manager` calling `record_payment`, or `finance_staff` calling `create_assistance_request` all fail with `FORBIDDEN_ROLE` with no data change.
8. **Cross-nonprofit isolation (`REQ-14`, `REQ-15`):** A `Harbor Aid` staff member cannot read, approve, reject, or pay a `Community Bridge` request or create a request using a `Community Bridge` participant/fund (`NOT_FOUND`).
9. **Missing/unknown identity (`REQ-12`):** Calling any tool with blank or unknown `STAFF_ID` fails with `MISSING_IDENTITY` or `UNKNOWN_IDENTITY`.
10. **Invalid inputs (`REQ-02`, `REQ-10`):** Zero, negative, `"10.123"`, or non-numeric amounts and empty purposes fail with `INVALID_INPUT` and leave data unchanged.
11. **End-to-end MCP (`REQ-01`, `REQ-16`):** Spawning the server over `stdio`, discovering tools, creating → approving → paying → fetching summary succeeds with clean JSON-RPC on `stdout` (logs only on `stderr`).

---

## 7. Implementation Methodology

| Step | Task | Depends On | Verification Gate |
| --- | --- | --- | --- |
| 1 | Project setup & pinned dependencies | — | `package.json`, `package-lock.json`, 0 vulnerabilities |
| 2 | Specification (`docs/specification.md`) | 1 | Reviewed before source code |
| 3 | Config, stderr logger, exact money helpers | 2 | Clean dollar ↔ cent conversion (incl. `19.99`, `0.01`, invalid strings) |
| 4 | Postgres connection, schema & `setupDatabase.js` | 3 | Repeatable reset seeds 2 nonprofits cleanly |
| 5 | Auth & role enforcement (`authentication.js`) | 4 | Missing/unknown/role checks verified |
| 6 | Core business service (`assistanceService.js`) | 5 | Atomic transactions for approve/pay |
| 7 | MCP tools & stdio server (`mcpTools.js`, `server.js`) | 6 | Server starts over stdio with no stdout log pollution |
| 8 | Automated tests (service, concurrency, MCP e2e) | 7 | `npm test` passes against Postgres |
| 9 | Reproducible demo script (`scripts/runDemo.js`) | 7 | `npm run demo` completes full workflow across 3 roles |
| 10 | README, submission summary & traceability map | 8, 9 | All doc commands verified against actual output |

**How AI-assisted work is scoped and reviewed:** Each subtask is small and single-purpose. After each subtask, the developer reviews the generated code against this specification, verifies edge cases independently (especially SQL locking, integer-cent parsing, and tenant filtering), and runs the real PostgreSQL and MCP stdio checks before moving on.

---

## 8. Production Security (HTTP-Hosted MCP Server)

In production, `STAFF_ID` environment variables would be replaced with **OAuth 2.1 / OIDC** over HTTPS:
- **Authorization flow:** The MCP client discovers the authorization server via Protected Resource Metadata (RFC 9728) and obtains a short-lived Bearer JWT access token (e.g., Auth0, Okta, or Cognito).
- **Token validation:** On every HTTP MCP request, middleware verifies the JWT signature against cached JWKS keys, issuer (`iss`), audience (`aud` matching this MCP server), expiration (`exp`), and required scopes.
- **Identity & tenant mapping:** Extract the stable user ID (`sub`) and look up the caller's active nonprofit membership and role in the database (or trust signed org/role claims mapped from the IdP). Reject tokens with missing/revoked memberships.
- **Defense in depth:** Keep `nonprofit_id` filters in every query, optionally add PostgreSQL Row-Level Security (RLS) keyed by session variable, log immutable audit events (actor, nonprofit, action, request ID, timestamp), apply rate limiting, and never expose stack traces or raw SQL errors to clients.

---

## 9. Open Questions & Assumptions

| Open Question | Assumption Made to Proceed |
| --- | --- |
| Can one staff member belong to multiple nonprofits? | Assume 1 staff member → 1 nonprofit and 1 role for this exercise. |
| Should duplicate identical requests (same participant, fund, amount, purpose) be blocked? | Allow separate requests; only payment recording is strictly single-time per request. |
| Should `approve_request` allow partial approval? | No — specification states full requested amount only. |
| Are funds allowed to be modified or topped up at runtime? | No — fund allocations are fixed except via `setup:database` reset. |
| Should `get_request` return a distinct error for cross-nonprofit IDs? | Return `NOT_FOUND` to avoid leaking existence of other nonprofits' records. |

---

## 10. Revision Log

| Date | Version | Change | Reason |
| --- | --- | --- | --- |
| 2026-12-25 | 1.0 | Initial specification saved before implementation | Baseline contract using PostgreSQL and Node.js |
| 2026-12-25 | 1.1 | Replaced custom `.env` parser/config wrapper with Node `--env-file-if-exists=.env` + `src/configuration/constants.js` and separate `DB_HOST`/`DB_PORT`/`DB_USER`/`DB_PASSWORD`/`DB_NAME` variables | Simpler, easier-to-read Node 24 config and avoids URL-encoding issues with special characters in passwords |
| 2026-12-25 | 1.2 | Moved SQL queries into table-wise subfolders under `src/repository/` and shared one PostgreSQL database (`bonterra_assistance`) for dev and tests with `--test-concurrency=1` | Cleaner separation of SQL from business rules and simpler local setup |

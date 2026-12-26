import assert from "node:assert/strict";
import { after, beforeEach, describe, test } from "node:test";
import { resetAndSeedDatabase } from "../scripts/setupDatabase.js";
import { resolveCurrentCaller } from "../src/authentication/authentication.js";
import { closeDatabasePool, queryDatabase } from "../src/configuration/database.js";
import { ERROR_CODES } from "../src/helpers/applicationError.js";
import {
  approveAssistanceRequest,
  createAssistanceRequest,
  getFundingSummary,
  getRequestDetails,
  listFunds,
  listParticipants,
  listRequests,
  recordAssistancePayment,
  rejectAssistanceRequest
} from "../src/services/assistanceService.js";

describe("Emergency Assistance Service", () => {
  beforeEach(async () => {
    await resetAndSeedDatabase();
  });

  after(async () => {
    await closeDatabasePool();
  });

  test("REQ-05/07/09/10: happy path matches $10,000 fund and $300 request example", async () => {
    const caseWorker = await resolveCurrentCaller("cb_case_worker_1");
    const programManager = await resolveCurrentCaller("cb_program_manager_1");
    const financeStaff = await resolveCurrentCaller("cb_finance_staff_1");

    // 1. Submit request -> Pending, does NOT reserve funding
    const created = await createAssistanceRequest(caseWorker, {
      participantId: "cb_participant_1",
      fundId: "cb_fund_rent",
      amountDollars: "300.00",
      purpose: "Emergency rent assistance"
    });

    assert.equal(created.request.status, "Pending");
    assert.equal(created.request.amountCents, 30_000);
    assert.equal(created.request.amountFormatted, "$300.00");

    const summaryAfterCreate = await getFundingSummary(caseWorker, { fundId: "cb_fund_rent" });
    assert.equal(summaryAfterCreate.totals.allocatedCents, 1_000_000);
    assert.equal(summaryAfterCreate.totals.committedCents, 0);
    assert.equal(summaryAfterCreate.totals.paidCents, 0);
    assert.equal(summaryAfterCreate.totals.availableCents, 1_000_000);
    assert.equal(summaryAfterCreate.totals.availableFormatted, "$10,000.00");

    // 2. Approve request -> Approved, commits $300, leaves $9,700 available
    const approved = await approveAssistanceRequest(programManager, {
      requestId: created.request.id,
      decisionNote: "Verified lease notice"
    });

    assert.equal(approved.request.status, "Approved");
    assert.equal(approved.fund.committedCents, 30_000);
    assert.equal(approved.fund.paidCents, 0);
    assert.equal(approved.fund.availableCents, 970_000);
    assert.equal(approved.fund.availableFormatted, "$9,700.00");

    // 3. Record payment -> Paid, moves $300 from committed to paid, available stays $9,700
    const paid = await recordAssistancePayment(financeStaff, {
      requestId: created.request.id,
      paymentNote: "Simulated check #1001"
    });

    assert.equal(paid.request.status, "Paid");
    assert.equal(paid.payment.amountCents, 30_000);
    assert.equal(paid.fund.committedCents, 0);
    assert.equal(paid.fund.paidCents, 30_000);
    assert.equal(paid.fund.availableCents, 970_000);
    assert.equal(paid.fund.availableFormatted, "$9,700.00");
  });

  test("REQ-10: exact cent-level arithmetic avoids floating-point drift", async () => {
    const caseWorker = await resolveCurrentCaller("cb_case_worker_1");
    const programManager = await resolveCurrentCaller("cb_program_manager_1");

    const first = await createAssistanceRequest(caseWorker, {
      participantId: "cb_participant_1",
      fundId: "cb_fund_utilities",
      amountDollars: "19.99",
      purpose: "Electric bill remainder"
    });

    const second = await createAssistanceRequest(caseWorker, {
      participantId: "cb_participant_1",
      fundId: "cb_fund_utilities",
      amountDollars: "0.01",
      purpose: "Rounding adjustment fee"
    });

    await approveAssistanceRequest(programManager, { requestId: first.request.id });
    const afterSecond = await approveAssistanceRequest(programManager, { requestId: second.request.id });

    assert.equal(first.request.amountCents, 1999);
    assert.equal(second.request.amountCents, 1);
    assert.equal(afterSecond.fund.committedCents, 2000);
    assert.equal(afterSecond.fund.committedFormatted, "$20.00");
    assert.equal(afterSecond.fund.availableCents, 498_000);
  });

  test("REQ-08: rejecting a Pending request leaves funding unchanged", async () => {
    const caseWorker = await resolveCurrentCaller("cb_case_worker_1");
    const programManager = await resolveCurrentCaller("cb_program_manager_1");

    const created = await createAssistanceRequest(caseWorker, {
      participantId: "cb_participant_2",
      fundId: "cb_fund_transit",
      amountDollars: "250.00",
      purpose: "Monthly bus pass"
    });

    const rejected = await rejectAssistanceRequest(programManager, {
      requestId: created.request.id,
      decisionNote: "Outside program window"
    });

    assert.equal(rejected.request.status, "Rejected");

    const summary = await getFundingSummary(programManager, { fundId: "cb_fund_transit" });
    assert.equal(summary.totals.committedCents, 0);
    assert.equal(summary.totals.paidCents, 0);
    assert.equal(summary.totals.availableCents, 100_000);
  });

  test("REQ-07/15: insufficient funding rejects approval and keeps state unchanged", async () => {
    const caseWorker = await resolveCurrentCaller("cb_case_worker_1");
    const programManager = await resolveCurrentCaller("cb_program_manager_1");

    // cb_fund_transit only has $1,000.00 allocated.
    const created = await createAssistanceRequest(caseWorker, {
      participantId: "cb_participant_1",
      fundId: "cb_fund_transit",
      amountDollars: "1200.00",
      purpose: "Vehicle transmission repair"
    });

    await assert.rejects(
      () => approveAssistanceRequest(programManager, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.INSUFFICIENT_FUNDS
    );

    const details = await getRequestDetails(programManager, { requestId: created.request.id });
    assert.equal(details.request.status, "Pending");

    const summary = await getFundingSummary(programManager, { fundId: "cb_fund_transit" });
    assert.equal(summary.totals.committedCents, 0);
    assert.equal(summary.totals.availableCents, 100_000);
  });

  test("REQ-06/09/15: repeated approvals, invalid transitions, and duplicate payments are blocked", async () => {
    const caseWorker = await resolveCurrentCaller("cb_case_worker_1");
    const programManager = await resolveCurrentCaller("cb_program_manager_1");
    const financeStaff = await resolveCurrentCaller("cb_finance_staff_1");

    const created = await createAssistanceRequest(caseWorker, {
      participantId: "cb_participant_1",
      fundId: "cb_fund_rent",
      amountDollars: "400.00",
      purpose: "Overdue rent portion"
    });

    // Cannot pay a Pending request.
    await assert.rejects(
      () => recordAssistancePayment(financeStaff, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.INVALID_STATE_TRANSITION
    );

    await approveAssistanceRequest(programManager, { requestId: created.request.id });

    // Cannot approve twice.
    await assert.rejects(
      () => approveAssistanceRequest(programManager, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.INVALID_STATE_TRANSITION
    );

    // Cannot reject after approval.
    await assert.rejects(
      () => rejectAssistanceRequest(programManager, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.INVALID_STATE_TRANSITION
    );

    // First payment succeeds.
    await recordAssistancePayment(financeStaff, { requestId: created.request.id });

    // Second payment (retry) must fail with DUPLICATE_PAYMENT and not double-charge.
    await assert.rejects(
      () => recordAssistancePayment(financeStaff, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.DUPLICATE_PAYMENT
    );

    const paymentCountResult = await queryDatabase(
      "SELECT COUNT(*)::int AS count FROM payments WHERE request_id = $1",
      [created.request.id]
    );
    assert.equal(paymentCountResult.rows[0].count, 1);

    const summary = await getFundingSummary(financeStaff, { fundId: "cb_fund_rent" });
    assert.equal(summary.totals.committedCents, 0);
    assert.equal(summary.totals.paidCents, 40_000);
    assert.equal(summary.totals.availableCents, 960_000);
  });

  test("REQ-11: competing concurrent approvals cannot overspend a fund", async () => {
    const caseWorker = await resolveCurrentCaller("cb_case_worker_1");
    const programManager = await resolveCurrentCaller("cb_program_manager_1");

    // Both requests ask for $600 from a $1,000 fund. Only ONE may succeed!
    const requestA = await createAssistanceRequest(caseWorker, {
      participantId: "cb_participant_1",
      fundId: "cb_fund_transit",
      amountDollars: "600.00",
      purpose: "Commuter car repair A"
    });

    const requestB = await createAssistanceRequest(caseWorker, {
      participantId: "cb_participant_2",
      fundId: "cb_fund_transit",
      amountDollars: "600.00",
      purpose: "Commuter car repair B"
    });

    const results = await Promise.allSettled([
      approveAssistanceRequest(programManager, { requestId: requestA.request.id }),
      approveAssistanceRequest(programManager, { requestId: requestB.request.id })
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, ERROR_CODES.INSUFFICIENT_FUNDS);

    const summary = await getFundingSummary(programManager, { fundId: "cb_fund_transit" });
    assert.equal(summary.totals.committedCents, 60_000);
    assert.equal(summary.totals.availableCents, 40_000);
  });

  test("REQ-13/15: role restrictions block unauthorized actions", async () => {
    const caseWorker = await resolveCurrentCaller("cb_case_worker_1");
    const programManager = await resolveCurrentCaller("cb_program_manager_1");
    const financeStaff = await resolveCurrentCaller("cb_finance_staff_1");

    const created = await createAssistanceRequest(caseWorker, {
      participantId: "cb_participant_1",
      fundId: "cb_fund_rent",
      amountDollars: "150.00",
      purpose: "Utility shutoff prevention"
    });

    // Case worker cannot approve, reject, or pay.
    await assert.rejects(
      () => approveAssistanceRequest(caseWorker, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.FORBIDDEN_ROLE
    );
    await assert.rejects(
      () => rejectAssistanceRequest(caseWorker, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.FORBIDDEN_ROLE
    );
    await assert.rejects(
      () => recordAssistancePayment(caseWorker, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.FORBIDDEN_ROLE
    );

    // Program manager cannot create or pay.
    await assert.rejects(
      () =>
        createAssistanceRequest(programManager, {
          participantId: "cb_participant_1",
          fundId: "cb_fund_rent",
          amountDollars: "50.00",
          purpose: "Bus fare"
        }),
      (error) => error.code === ERROR_CODES.FORBIDDEN_ROLE
    );
    await assert.rejects(
      () => recordAssistancePayment(programManager, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.FORBIDDEN_ROLE
    );

    // Finance staff cannot create, approve, or reject.
    await assert.rejects(
      () =>
        createAssistanceRequest(financeStaff, {
          participantId: "cb_participant_1",
          fundId: "cb_fund_rent",
          amountDollars: "50.00",
          purpose: "Bus fare"
        }),
      (error) => error.code === ERROR_CODES.FORBIDDEN_ROLE
    );
    await assert.rejects(
      () => approveAssistanceRequest(financeStaff, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.FORBIDDEN_ROLE
    );
    await assert.rejects(
      () => rejectAssistanceRequest(financeStaff, { requestId: created.request.id }),
      (error) => error.code === ERROR_CODES.FORBIDDEN_ROLE
    );
  });

  test("REQ-14/15: cross-nonprofit access is blocked", async () => {
    const cbCaseWorker = await resolveCurrentCaller("cb_case_worker_1");
    const haCaseWorker = await resolveCurrentCaller("ha_case_worker_1");
    const haProgramManager = await resolveCurrentCaller("ha_program_manager_1");
    const haFinanceStaff = await resolveCurrentCaller("ha_finance_staff_1");

    const cbRequest = await createAssistanceRequest(cbCaseWorker, {
      participantId: "cb_participant_1",
      fundId: "cb_fund_rent",
      amountDollars: "200.00",
      purpose: "Rent deposit help"
    });

    // Harbor Aid lists must not contain Community Bridge records.
    const haParticipants = await listParticipants(haCaseWorker);
    assert.equal(haParticipants.participants.every((p) => p.id.startsWith("ha_")), true);

    const haFunds = await listFunds(haCaseWorker);
    assert.equal(haFunds.funds.every((f) => f.id.startsWith("ha_")), true);

    const haRequests = await listRequests(haCaseWorker);
    assert.equal(haRequests.requests.length, 0);

    // Harbor Aid cannot read, approve, reject, or pay Community Bridge's request.
    await assert.rejects(
      () => getRequestDetails(haCaseWorker, { requestId: cbRequest.request.id }),
      (error) => error.code === ERROR_CODES.NOT_FOUND
    );
    await assert.rejects(
      () => approveAssistanceRequest(haProgramManager, { requestId: cbRequest.request.id }),
      (error) => error.code === ERROR_CODES.NOT_FOUND
    );
    await assert.rejects(
      () => rejectAssistanceRequest(haProgramManager, { requestId: cbRequest.request.id }),
      (error) => error.code === ERROR_CODES.NOT_FOUND
    );
    await assert.rejects(
      () => recordAssistancePayment(haFinanceStaff, { requestId: cbRequest.request.id }),
      (error) => error.code === ERROR_CODES.NOT_FOUND
    );

    // Harbor Aid cannot create a request pointing at a Community Bridge fund or participant.
    await assert.rejects(
      () =>
        createAssistanceRequest(haCaseWorker, {
          participantId: "cb_participant_1",
          fundId: "ha_fund_housing",
          amountDollars: "100.00",
          purpose: "Cross-tenant participant test"
        }),
      (error) => error.code === ERROR_CODES.NOT_FOUND
    );
    await assert.rejects(
      () =>
        createAssistanceRequest(haCaseWorker, {
          participantId: "ha_participant_1",
          fundId: "cb_fund_rent",
          amountDollars: "100.00",
          purpose: "Cross-tenant fund test"
        }),
      (error) => error.code === ERROR_CODES.NOT_FOUND
    );
  });

  test("REQ-12: missing and unknown identities are rejected", async () => {
    await assert.rejects(
      () => resolveCurrentCaller(""),
      (error) => error.code === ERROR_CODES.MISSING_IDENTITY
    );
    await assert.rejects(
      () => resolveCurrentCaller("   "),
      (error) => error.code === ERROR_CODES.MISSING_IDENTITY
    );
    await assert.rejects(
      () => resolveCurrentCaller("does_not_exist"),
      (error) => error.code === ERROR_CODES.UNKNOWN_IDENTITY
    );
  });

  test("REQ-02/10/15: invalid inputs are rejected without changing data", async () => {
    const caseWorker = await resolveCurrentCaller("cb_case_worker_1");

    const invalidAmounts = [0, -50, "0.00", "-10.00", "10.123", "abc", "", null];
    for (const amountDollars of invalidAmounts) {
      await assert.rejects(
        () =>
          createAssistanceRequest(caseWorker, {
            participantId: "cb_participant_1",
            fundId: "cb_fund_rent",
            amountDollars,
            purpose: "Valid purpose text"
          }),
        (error) => error.code === ERROR_CODES.INVALID_INPUT
      );
    }

    await assert.rejects(
      () =>
        createAssistanceRequest(caseWorker, {
          participantId: "cb_participant_1",
          fundId: "cb_fund_rent",
          amountDollars: "100.00",
          purpose: "No"
        }),
      (error) => error.code === ERROR_CODES.INVALID_INPUT
    );

    const requests = await listRequests(caseWorker);
    assert.equal(requests.requests.length, 0);
  });
});

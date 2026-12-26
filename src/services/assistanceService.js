import { randomUUID } from "node:crypto";
import { requireStaffRole } from "../authentication/authentication.js";
import { REQUEST_STATUSES, STAFF_ROLES } from "../configuration/constants.js";
import { runInTransaction } from "../configuration/database.js";
import { ApplicationError, ERROR_CODES } from "../helpers/applicationError.js";
import {
  calculateAvailableCents,
  formatCentsAsDollars,
  parseDollarsToCents,
  toSafeIntegerCents
} from "../helpers/moneyHelpers.js";
import {
  findAssistanceRequestByIdAndNonprofit,
  findAssistanceRequestByIdAndNonprofitForUpdate,
  insertAssistanceRequest,
  listAssistanceRequestsByNonprofit,
  markAssistanceRequestApproved,
  markAssistanceRequestPaid,
  markAssistanceRequestRejected
} from "../repository/assistanceRequests/assistanceRequestsRepository.js";
import {
  addCommittedAmountToFund,
  findFundByIdAndNonprofit,
  findFundByIdAndNonprofitForUpdate,
  listFundsByNonprofit,
  moveFundAmountFromCommittedToPaid
} from "../repository/funds/fundsRepository.js";
import {
  findParticipantByIdAndNonprofit,
  listParticipantsByNonprofit
} from "../repository/participants/participantsRepository.js";
import {
  findPaymentByRequestIdAndNonprofit,
  insertPaymentRecord
} from "../repository/payments/paymentsRepository.js";

const VALID_STATUS_VALUES = Object.values(REQUEST_STATUSES);

// ----- Simple validation helpers -----

function validateRequiredText(rawValue, fieldName, minimumLength = 1, maximumLength = 500) {
  const cleaned = typeof rawValue === "string" ? rawValue.trim() : "";

  if (cleaned.length < minimumLength) {
    throw new ApplicationError(
      ERROR_CODES.INVALID_INPUT,
      `${fieldName} must be at least ${minimumLength} character(s) long.`
    );
  }

  if (cleaned.length > maximumLength) {
    throw new ApplicationError(
      ERROR_CODES.INVALID_INPUT,
      `${fieldName} cannot exceed ${maximumLength} characters.`
    );
  }

  return cleaned;
}

function validateOptionalNote(rawNote, fieldName) {
  if (rawNote === undefined || rawNote === null) {
    return null;
  }

  if (typeof rawNote !== "string") {
    throw new ApplicationError(ERROR_CODES.INVALID_INPUT, `${fieldName} must be a string.`);
  }

  const cleaned = rawNote.trim();

  if (cleaned.length > 500) {
    throw new ApplicationError(
      ERROR_CODES.INVALID_INPUT,
      `${fieldName} cannot exceed 500 characters.`
    );
  }

  return cleaned === "" ? null : cleaned;
}

// ----- Row-to-API formatters (keep integer cents + formatted USD strings together) -----

function formatFundSummary(fundRow) {
  const allocatedCents = toSafeIntegerCents(fundRow.allocated_cents, "allocated_cents");
  const committedCents = toSafeIntegerCents(fundRow.committed_cents, "committed_cents");
  const paidCents = toSafeIntegerCents(fundRow.paid_cents, "paid_cents");
  const availableCents = calculateAvailableCents(allocatedCents, committedCents, paidCents);

  return {
    id: fundRow.id,
    name: fundRow.name,
    nonprofitId: fundRow.nonprofit_id,
    allocatedCents,
    allocatedFormatted: formatCentsAsDollars(allocatedCents),
    committedCents,
    committedFormatted: formatCentsAsDollars(committedCents),
    paidCents,
    paidFormatted: formatCentsAsDollars(paidCents),
    availableCents,
    availableFormatted: formatCentsAsDollars(availableCents)
  };
}

function formatAssistanceRequest(requestRow) {
  const amountCents = toSafeIntegerCents(requestRow.amount_cents, "amount_cents");

  return {
    id: requestRow.id,
    nonprofitId: requestRow.nonprofit_id,
    participantId: requestRow.participant_id,
    fundId: requestRow.fund_id,
    createdByStaffId: requestRow.created_by_staff_id,
    purpose: requestRow.purpose,
    amountCents,
    amountFormatted: formatCentsAsDollars(amountCents),
    status: requestRow.status,
    decidedByStaffId: requestRow.decided_by_staff_id,
    decisionNote: requestRow.decision_note,
    createdAt: new Date(requestRow.created_at).toISOString(),
    decidedAt: requestRow.decided_at ? new Date(requestRow.decided_at).toISOString() : null,
    paidAt: requestRow.paid_at ? new Date(requestRow.paid_at).toISOString() : null
  };
}

function formatPayment(paymentRow) {
  const amountCents = toSafeIntegerCents(paymentRow.amount_cents, "amount_cents");

  return {
    id: paymentRow.id,
    requestId: paymentRow.request_id,
    nonprofitId: paymentRow.nonprofit_id,
    fundId: paymentRow.fund_id,
    recordedByStaffId: paymentRow.recorded_by_staff_id,
    amountCents,
    amountFormatted: formatCentsAsDollars(amountCents),
    paymentNote: paymentRow.payment_note,
    paidAt: new Date(paymentRow.paid_at).toISOString()
  };
}

// ----- Read operations (all 3 staff roles within their own nonprofit) -----

export async function listParticipants(caller) {
  const rows = await listParticipantsByNonprofit(caller.nonprofitId);

  return {
    nonprofitId: caller.nonprofitId,
    participants: rows.map((row) => ({
      id: row.id,
      fullName: row.full_name,
      email: row.email
    }))
  };
}

export async function listFunds(caller) {
  const rows = await listFundsByNonprofit(caller.nonprofitId);

  return {
    nonprofitId: caller.nonprofitId,
    funds: rows.map(formatFundSummary)
  };
}

export async function getFundingSummary(caller, input = {}) {
  let fundRows;

  if (input.fundId !== undefined && input.fundId !== null && input.fundId !== "") {
    const fundId = validateRequiredText(input.fundId, "fundId");
    const fundRow = await findFundByIdAndNonprofit(fundId, caller.nonprofitId);

    if (fundRow === null) {
      throw new ApplicationError(
        ERROR_CODES.NOT_FOUND,
        `Fund "${fundId}" was not found in your nonprofit.`
      );
    }

    fundRows = [fundRow];
  } else {
    fundRows = await listFundsByNonprofit(caller.nonprofitId);
  }

  const funds = fundRows.map(formatFundSummary);

  const totalAllocatedCents = funds.reduce((sum, fund) => sum + fund.allocatedCents, 0);
  const totalCommittedCents = funds.reduce((sum, fund) => sum + fund.committedCents, 0);
  const totalPaidCents = funds.reduce((sum, fund) => sum + fund.paidCents, 0);
  const totalAvailableCents = calculateAvailableCents(
    totalAllocatedCents,
    totalCommittedCents,
    totalPaidCents
  );

  return {
    nonprofitId: caller.nonprofitId,
    totals: {
      allocatedCents: totalAllocatedCents,
      allocatedFormatted: formatCentsAsDollars(totalAllocatedCents),
      committedCents: totalCommittedCents,
      committedFormatted: formatCentsAsDollars(totalCommittedCents),
      paidCents: totalPaidCents,
      paidFormatted: formatCentsAsDollars(totalPaidCents),
      availableCents: totalAvailableCents,
      availableFormatted: formatCentsAsDollars(totalAvailableCents)
    },
    funds
  };
}

export async function listRequests(caller, filters = {}) {
  const validatedFilters = {};

  if (filters.status !== undefined && filters.status !== null && filters.status !== "") {
    if (!VALID_STATUS_VALUES.includes(filters.status)) {
      throw new ApplicationError(
        ERROR_CODES.INVALID_INPUT,
        `Status must be one of: ${VALID_STATUS_VALUES.join(", ")}.`
      );
    }
    validatedFilters.status = filters.status;
  }

  if (filters.fundId !== undefined && filters.fundId !== null && filters.fundId !== "") {
    validatedFilters.fundId = validateRequiredText(filters.fundId, "fundId");
  }

  if (filters.participantId !== undefined && filters.participantId !== null && filters.participantId !== "") {
    validatedFilters.participantId = validateRequiredText(filters.participantId, "participantId");
  }

  const rows = await listAssistanceRequestsByNonprofit(caller.nonprofitId, validatedFilters);

  return {
    nonprofitId: caller.nonprofitId,
    requests: rows.map(formatAssistanceRequest)
  };
}

export async function getRequestDetails(caller, input = {}) {
  const requestId = validateRequiredText(input.requestId, "requestId");
  const requestRow = await findAssistanceRequestByIdAndNonprofit(requestId, caller.nonprofitId);

  if (requestRow === null) {
    throw new ApplicationError(
      ERROR_CODES.NOT_FOUND,
      `Assistance request "${requestId}" was not found in your nonprofit.`
    );
  }

  const paymentRow = await findPaymentByRequestIdAndNonprofit(requestId, caller.nonprofitId);

  return {
    request: formatAssistanceRequest(requestRow),
    payment: paymentRow ? formatPayment(paymentRow) : null
  };
}

// ----- Write operations (strictly role-checked and atomic) -----

// Case worker submits a new Pending request. Does NOT reserve any money.
export async function createAssistanceRequest(caller, input = {}) {
  requireStaffRole(caller, [STAFF_ROLES.CASE_WORKER]);

  const participantId = validateRequiredText(input.participantId, "participantId");
  const fundId = validateRequiredText(input.fundId, "fundId");
  const purpose = validateRequiredText(input.purpose, "purpose", 3, 500);
  const amountCents = parseDollarsToCents(input.amountDollars);

  const participantRow = await findParticipantByIdAndNonprofit(participantId, caller.nonprofitId);
  if (participantRow === null) {
    throw new ApplicationError(
      ERROR_CODES.NOT_FOUND,
      `Participant "${participantId}" was not found in your nonprofit.`
    );
  }

  const fundRow = await findFundByIdAndNonprofit(fundId, caller.nonprofitId);
  if (fundRow === null) {
    throw new ApplicationError(
      ERROR_CODES.NOT_FOUND,
      `Fund "${fundId}" was not found in your nonprofit.`
    );
  }

  const createdRow = await insertAssistanceRequest({
    id: `req_${randomUUID()}`,
    nonprofitId: caller.nonprofitId,
    participantId,
    fundId,
    createdByStaffId: caller.id,
    purpose,
    amountCents
  });

  return {
    request: formatAssistanceRequest(createdRow)
  };
}

// Program manager approves a Pending request and atomically reserves the full amount.
// Row locks (`FOR UPDATE`) prevent competing approvals from overspending the same fund.
export async function approveAssistanceRequest(caller, input = {}) {
  requireStaffRole(caller, [STAFF_ROLES.PROGRAM_MANAGER]);

  const requestId = validateRequiredText(input.requestId, "requestId");
  const decisionNote = validateOptionalNote(input.decisionNote, "decisionNote");

  return runInTransaction(async (client) => {
    const requestRow = await findAssistanceRequestByIdAndNonprofitForUpdate(
      client,
      requestId,
      caller.nonprofitId
    );

    if (requestRow === null) {
      throw new ApplicationError(
        ERROR_CODES.NOT_FOUND,
        `Assistance request "${requestId}" was not found in your nonprofit.`
      );
    }

    if (requestRow.status !== REQUEST_STATUSES.PENDING) {
      throw new ApplicationError(
        ERROR_CODES.INVALID_STATE_TRANSITION,
        `Only Pending requests can be approved. Current status is "${requestRow.status}".`
      );
    }

    const requestAmountCents = toSafeIntegerCents(requestRow.amount_cents, "amount_cents");

    const lockedFundRow = await findFundByIdAndNonprofitForUpdate(
      client,
      requestRow.fund_id,
      caller.nonprofitId
    );

    if (lockedFundRow === null) {
      throw new ApplicationError(
        ERROR_CODES.NOT_FOUND,
        `Fund "${requestRow.fund_id}" was not found in your nonprofit.`
      );
    }

    const allocatedCents = toSafeIntegerCents(lockedFundRow.allocated_cents, "allocated_cents");
    const committedCents = toSafeIntegerCents(lockedFundRow.committed_cents, "committed_cents");
    const paidCents = toSafeIntegerCents(lockedFundRow.paid_cents, "paid_cents");
    const availableCents = calculateAvailableCents(allocatedCents, committedCents, paidCents);

    if (availableCents < requestAmountCents) {
      throw new ApplicationError(
        ERROR_CODES.INSUFFICIENT_FUNDS,
        `Available funding (${formatCentsAsDollars(availableCents)}) is less than requested amount (${formatCentsAsDollars(requestAmountCents)}).`
      );
    }

    const updatedFundRow = await addCommittedAmountToFund(
      client,
      requestRow.fund_id,
      caller.nonprofitId,
      requestAmountCents
    );

    const updatedRequestRow = await markAssistanceRequestApproved(
      client,
      requestId,
      caller.nonprofitId,
      caller.id,
      decisionNote
    );

    return {
      request: formatAssistanceRequest(updatedRequestRow),
      fund: formatFundSummary(updatedFundRow)
    };
  });
}

// Program manager rejects a Pending request without changing any fund balances.
export async function rejectAssistanceRequest(caller, input = {}) {
  requireStaffRole(caller, [STAFF_ROLES.PROGRAM_MANAGER]);

  const requestId = validateRequiredText(input.requestId, "requestId");
  const decisionNote = validateOptionalNote(input.decisionNote, "decisionNote");

  return runInTransaction(async (client) => {
    const requestRow = await findAssistanceRequestByIdAndNonprofitForUpdate(
      client,
      requestId,
      caller.nonprofitId
    );

    if (requestRow === null) {
      throw new ApplicationError(
        ERROR_CODES.NOT_FOUND,
        `Assistance request "${requestId}" was not found in your nonprofit.`
      );
    }

    if (requestRow.status !== REQUEST_STATUSES.PENDING) {
      throw new ApplicationError(
        ERROR_CODES.INVALID_STATE_TRANSITION,
        `Only Pending requests can be rejected. Current status is "${requestRow.status}".`
      );
    }

    const updatedRequestRow = await markAssistanceRequestRejected(
      client,
      requestId,
      caller.nonprofitId,
      caller.id,
      decisionNote
    );

    return {
      request: formatAssistanceRequest(updatedRequestRow)
    };
  });
}

// Finance staff records a simulated full payment for an Approved request.
// Moves the amount from committed -> paid without reducing available funding a second time.
export async function recordAssistancePayment(caller, input = {}) {
  requireStaffRole(caller, [STAFF_ROLES.FINANCE_STAFF]);

  const requestId = validateRequiredText(input.requestId, "requestId");
  const paymentNote = validateOptionalNote(input.paymentNote, "paymentNote");

  return runInTransaction(async (client) => {
    const requestRow = await findAssistanceRequestByIdAndNonprofitForUpdate(
      client,
      requestId,
      caller.nonprofitId
    );

    if (requestRow === null) {
      throw new ApplicationError(
        ERROR_CODES.NOT_FOUND,
        `Assistance request "${requestId}" was not found in your nonprofit.`
      );
    }

    if (requestRow.status === REQUEST_STATUSES.PAID) {
      throw new ApplicationError(
        ERROR_CODES.DUPLICATE_PAYMENT,
        `Payment has already been recorded for request "${requestId}".`
      );
    }

    if (requestRow.status !== REQUEST_STATUSES.APPROVED) {
      throw new ApplicationError(
        ERROR_CODES.INVALID_STATE_TRANSITION,
        `Only Approved requests can be paid. Current status is "${requestRow.status}".`
      );
    }

    const amountCents = toSafeIntegerCents(requestRow.amount_cents, "amount_cents");

    const lockedFundRow = await findFundByIdAndNonprofitForUpdate(
      client,
      requestRow.fund_id,
      caller.nonprofitId
    );

    if (lockedFundRow === null) {
      throw new ApplicationError(
        ERROR_CODES.NOT_FOUND,
        `Fund "${requestRow.fund_id}" was not found in your nonprofit.`
      );
    }

    const committedCents = toSafeIntegerCents(lockedFundRow.committed_cents, "committed_cents");
    if (committedCents < amountCents) {
      throw new ApplicationError(
        ERROR_CODES.DATABASE_ERROR,
        "Fund committed balance is lower than the approved request amount."
      );
    }

    const updatedFundRow = await moveFundAmountFromCommittedToPaid(
      client,
      requestRow.fund_id,
      caller.nonprofitId,
      amountCents
    );

    const paymentRow = await insertPaymentRecord(client, {
      id: `pay_${randomUUID()}`,
      requestId,
      nonprofitId: caller.nonprofitId,
      fundId: requestRow.fund_id,
      recordedByStaffId: caller.id,
      amountCents,
      paymentNote
    });

    const updatedRequestRow = await markAssistanceRequestPaid(
      client,
      requestId,
      caller.nonprofitId
    );

    return {
      request: formatAssistanceRequest(updatedRequestRow),
      payment: formatPayment(paymentRow),
      fund: formatFundSummary(updatedFundRow)
    };
  });
}

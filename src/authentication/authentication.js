import { ApplicationError, ERROR_CODES } from "../helpers/applicationError.js";
import { findStaffMemberById } from "../repository/staffMembers/staffMembersRepository.js";

// Resolves the caller strictly from the trusted server-side STAFF_ID environment variable.
// Tool arguments, prompts, or stored text can NEVER choose or override the caller identity.
export async function resolveCurrentCaller(configuredStaffId = process.env.STAFF_ID) {
  const staffId = typeof configuredStaffId === "string" ? configuredStaffId.trim() : "";

  if (staffId === "") {
    throw new ApplicationError(
      ERROR_CODES.MISSING_IDENTITY,
      "Missing STAFF_ID environment variable. Set a valid fixture staff identity on the server."
    );
  }

  const staffRow = await findStaffMemberById(staffId);

  if (staffRow === null) {
    throw new ApplicationError(
      ERROR_CODES.UNKNOWN_IDENTITY,
      `Unknown staff identity: "${staffId}".`
    );
  }

  return {
    id: staffRow.id,
    nonprofitId: staffRow.nonprofit_id,
    fullName: staffRow.full_name,
    role: staffRow.role
  };
}

// Ensures the resolved caller holds one of the permitted roles for an action.
export function requireStaffRole(caller, allowedRoles) {
  if (!allowedRoles.includes(caller.role)) {
    const allowedText = allowedRoles.join(" or ");
    throw new ApplicationError(
      ERROR_CODES.FORBIDDEN_ROLE,
      `Role "${caller.role}" is not permitted to perform this action. Required role: ${allowedText}.`
    );
  }
}

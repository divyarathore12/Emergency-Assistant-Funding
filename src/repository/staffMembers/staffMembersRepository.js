import { queryDatabase } from "../../configuration/database.js";

// All SQL queries for the `staff_members` table live here.
export async function findStaffMemberById(staffId) {
  const result = await queryDatabase(
    `SELECT id, nonprofit_id, full_name, role
     FROM staff_members
     WHERE id = $1`,
    [staffId]
  );

  return result.rows[0] ?? null;
}

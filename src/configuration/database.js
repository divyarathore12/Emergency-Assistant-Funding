import pg from "pg";

const { Pool } = pg;

let databasePool = null;

// Lazily create a single shared PostgreSQL connection pool for the process.
export function getDatabasePool() {
  if (databasePool !== null) {
    return databasePool;
  }

  const requiredVariables = ["DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DB_NAME"];
  const missingVariables = requiredVariables.filter((name) => !process.env[name]);

  if (missingVariables.length > 0) {
    throw new Error(
      `Missing database environment variables: ${missingVariables.join(", ")}. Check your .env file.`
    );
  }

  databasePool = new Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
  });
  return databasePool;
}

// Convenience helper for single read/write queries outside a transaction.
export function queryDatabase(sqlText, parameters = []) {
  return getDatabasePool().query(sqlText, parameters);
}

// Runs multiple queries inside one atomic PostgreSQL transaction.
// Commits if everything succeeds; rolls back on any error so partial updates never stick.
export async function runInTransaction(workFunction) {
  const client = await getDatabasePool().connect();

  try {
    await client.query("BEGIN");
    const result = await workFunction(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Cleanly closes all pooled connections so scripts and tests exit without hanging.
export async function closeDatabasePool() {
  if (databasePool !== null) {
    await databasePool.end();
    databasePool = null;
  }
}

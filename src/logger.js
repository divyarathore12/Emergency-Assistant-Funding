function writeLogEntry(level, message, details = null) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message
  };

  if (details !== null && details !== undefined) {
    entry.details = details;
  }

  process.stderr.write(`${JSON.stringify(entry)}\n`);
}

export const logger = {
  info(message, details) {
    writeLogEntry("info", message, details);
  },
  warn(message, details) {
    writeLogEntry("warn", message, details);
  },
  error(message, details) {
    writeLogEntry("error", message, details);
  }
};

import pino from "pino";

export function createLogger(nodeEnv: string): pino.Logger {
  return pino({
    level: nodeEnv === "test" ? "silent" : (process.env.LOG_LEVEL ?? "info"),
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "password",
        "*.password",
        "passwordHash",
        "*.passwordHash",
        "refreshToken",
        "*.refreshToken",
        "accessToken",
        "*.accessToken",
        "refreshTokenHash",
        "*.refreshTokenHash",
      ],
      censor: "[REDACTED]",
    },
  });
}

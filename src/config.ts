import { DEMO_IE_TENANT_ID, DEMO_OTHER_TENANT_ID } from "./facts/demo-facts.js";

export class ConfigError extends Error {}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "")
    throw new ConfigError(`${name} must be set (see .env.example)`);
  return value;
}

/** Demo API keys come from the environment so nothing usable is committed. */
export function demoApiKeys(): Record<string, string> {
  return {
    [DEMO_IE_TENANT_ID]: requireEnv("DEMO_API_KEY_IE"),
    [DEMO_OTHER_TENANT_ID]: requireEnv("DEMO_API_KEY_OTHER"),
  };
}

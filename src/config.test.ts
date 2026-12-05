import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("WEBHOOK_ALLOWED_HOSTS", () => {
  it("is lower-cased with trailing dots stripped, like webhook URL hosts", () => {
    const c = loadConfig({
      DATABASE_URL: "postgres://u:p@localhost:5432/db",
      WEBHOOK_ALLOWED_HOSTS: " Hooks.Example. , other.test,, ",
    } as NodeJS.ProcessEnv);
    expect(c.webhookAllowedHosts).toEqual(["hooks.example", "other.test"]);
  });
});

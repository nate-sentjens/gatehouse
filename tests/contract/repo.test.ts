// Static checks of submission files (not HTTP). R1 (port), R9, R156, R158.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (p: string) => readFileSync(ROOT + p, "utf8");
const compose = () => read("docker-compose.yml");

/** Value or `${VAR:-default}` default for an env var in the compose file. */
function composeDefault(name: string): string | undefined {
  const m = new RegExp(`^\\s*-?\\s*${name}\\s*[:=]\\s*(.*)$`, "m").exec(compose());
  if (!m) return undefined;
  let v = m[1]!.trim().replace(/^["']|["']$/g, "");
  const sub = /^\$\{[A-Z_]+:-([^}]*)\}$/.exec(v);
  if (sub) v = sub[1]!;
  return v.replace(/^["']|["']$/g, "");
}

describe("repo and submission", () => {
  it("R1: docker-compose.yml is at the repo root and publishes port 8080", () => {
    expect(existsSync(ROOT + "docker-compose.yml")).toBe(true);
    expect(compose()).toMatch(/["']?8080:8080["']?/);
  });

  it("R9: compose sets the spec env vars with their defaults", () => {
    expect(composeDefault("ORDER_HOLD_SECONDS")).toBe("600");
    expect(composeDefault("WEBHOOK_RETRY_BASE_SECONDS")).toBe("2");
    expect(compose()).toMatch(/WEBHOOK_ALLOWED_HOSTS/);
    expect(composeDefault("WEBHOOK_ALLOWED_HOSTS")).toBe("");
  });

  it("R156: no .env is committed and compose does not need one", () => {
    const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n");
    expect(tracked.filter((f) => /(^|\/)\.env(\.|$)/.test(f))).toEqual([]);
    expect(compose()).not.toMatch(/^\s*env_file\s*:/m);
  });

  it("R156: no obvious hardcoded secrets in tracked source", () => {
    const tracked = execFileSync("git", ["ls-files", "src", "migrations", "docker-compose.yml"], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    for (const f of tracked) {
      const text = read(f);
      expect(text, f).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
      expect(text, f).not.toMatch(/\b(sk|pk)_(live|test)_[A-Za-z0-9]{16,}/);
      expect(text, f).not.toMatch(/AKIA[0-9A-Z]{16}/);
    }
  });

  it("R158: README.md, HARNESS.md and DECISIONS.md exist; README covers architecture, tests and limitations", () => {
    for (const f of ["README.md", "HARNESS.md", "DECISIONS.md"]) {
      expect(existsSync(ROOT + f), f).toBe(true);
      expect(read(f).trim().length, f).toBeGreaterThan(100);
    }
    const readme = read("README.md").toLowerCase();
    expect(readme).toMatch(/architecture/);
    expect(readme).toMatch(/test/);
    expect(readme).toMatch(/known limitations/);
  });
});

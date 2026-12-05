import { describe, expect, it } from "vitest";
import { blockedAtRegistration, isBlockedIp, parseWebhookUrl, resolveForDelivery } from "./ssrf.js";

describe("R152: blocked addresses", () => {
  it.each([
    "127.0.0.1", "10.0.0.5", "192.168.1.10", "172.16.0.1", "172.31.255.255", "169.254.169.254",
    "0.0.0.0", "100.64.0.1", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:10.1.2.3",
    "::ffff:7f00:1", "::7f00:1", "64:ff9b::a9fe:a9fe", "2002:a00:1::", "2001:0:4136:e378::1", "fec0::1",
  ])("%s is blocked", (ip) => expect(isBlockedIp(ip)).toBe(true));

  it.each(["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::1111"])("%s is allowed", (ip) =>
    expect(isBlockedIp(ip)).toBe(false),
  );
});

describe("R151: URL parsing", () => {
  it("accepts http and https only", () => {
    expect(parseWebhookUrl("https://example.com/h", [])).not.toBeNull();
    expect(parseWebhookUrl("http://example.com/h", [])).not.toBeNull();
    for (const u of ["ftp://example.com/", "file:///etc/passwd", "gopher://x/", "not a url", "http://u:p@example.com/"]) {
      expect(parseWebhookUrl(u, [])).toBeNull();
    }
  });

  it("R153: allowed hosts match exactly, ignoring case", () => {
    expect(parseWebhookUrl("http://HOST.Docker.Internal:9/h", ["host.docker.internal"])?.allowed).toBe(true);
    expect(parseWebhookUrl("http://evil.host.docker.internal/h", ["host.docker.internal"])?.allowed).toBe(false);
  });
});

describe("R152: registration and delivery checks", () => {
  const to = (addrs: string[]) => async () => addrs;
  const fail = async () => {
    throw new Error("ENOTFOUND");
  };
  const t = (u: string, allowed: string[] = []) => parseWebhookUrl(u, allowed)!;

  it("rejects blocked literals and names, and names resolving to blocked addresses", async () => {
    expect(await blockedAtRegistration(t("http://127.0.0.1/"), fail)).toBe(true);
    expect(await blockedAtRegistration(t("http://[::1]/"), fail)).toBe(true);
    expect(await blockedAtRegistration(t("http://localhost/"), fail)).toBe(true);
    expect(await blockedAtRegistration(t("http://rebind.example/"), to(["93.184.216.34", "10.0.0.1"]))).toBe(true);
  });

  it("accepts a host that doesn't resolve, and allowed hosts", async () => {
    expect(await blockedAtRegistration(t("http://does-not-exist.invalid/"), fail)).toBe(false);
    expect(await blockedAtRegistration(t("http://inside/", ["inside"]), to(["10.0.0.1"]))).toBe(false);
  });

  it("pins a safe address at delivery; null when blocked or unresolvable", async () => {
    expect(await resolveForDelivery(t("http://ok.example/"), to(["93.184.216.34"]))).toBe("93.184.216.34");
    expect(await resolveForDelivery(t("http://bad.example/"), to(["169.254.169.254"]))).toBeNull();
    expect(await resolveForDelivery(t("http://gone.example/"), fail)).toBeNull();
    expect(await resolveForDelivery(t("http://inside/", ["inside"]), to(["192.168.65.254"]))).toBe("192.168.65.254");
  });
});

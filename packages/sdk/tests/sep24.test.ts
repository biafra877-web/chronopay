import { describe, expect, it } from "vitest";
import {
  assertSafeAnchorDomain,
  assertSafeHttpsUrl,
  getSep24Info,
  initiateSep24Withdraw,
  initiateSep31Send,
  parseStellarToml,
  requestAnchorSep10Challenge,
  submitAnchorSep10Challenge,
} from "../src/sep24.js";

describe("SEP-24 / SEP-31 Anchor Client", () => {
  it("parses stellar.toml anchor endpoints", () => {
    const toml = `
      SIGNING_KEY="GABC123"
      WEB_AUTH_ENDPOINT="https://anchor.example/auth"
      TRANSFER_SERVER_SEP0024="https://anchor.example/sep24"
      DIRECT_PAYMENT_SERVER="https://anchor.example/sep31"
    `;
    const parsed = parseStellarToml("anchor.example", toml);
    expect(parsed.signingKey).toBe("GABC123");
    expect(parsed.webAuthEndpoint).toBe("https://anchor.example/auth");
    expect(parsed.transferServerSep24).toBe("https://anchor.example/sep24");
    expect(parsed.directPaymentServer).toBe("https://anchor.example/sep31");
  });

  it("initiates SEP-24 interactive withdrawal and SEP-31 send", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/transactions/withdraw/interactive")) {
        return new Response(
          JSON.stringify({
            type: "interactive_customer_info_needed",
            url: "https://anchor.example/kyc/123",
            id: "sep24-tx-1",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          id: "sep31-tx-1",
          stellar_account_id: "GANCHORACCOUNT",
          stellar_memo_type: "hash",
          stellar_memo: "abcd",
        }),
        { status: 200 },
      );
    };

    const sep24 = await initiateSep24Withdraw({
      transferServerUrl: "https://anchor.example/sep24",
      assetCode: "USDC",
      account: "GWORKER123",
      jwtToken: "jwt-token",
      amount: "100",
      fetchImpl: mockFetch,
    });
    expect(sep24.id).toBe("sep24-tx-1");

    const sep31 = await initiateSep31Send({
      directPaymentServer: "https://anchor.example/sep31",
      assetCode: "USDC",
      amount: "250",
      jwtToken: "jwt-token",
      fetchImpl: mockFetch,
    });
    expect(sep31.id).toBe("sep31-tx-1");
    expect(sep31.stellar_account_id).toBe("GANCHORACCOUNT");
  });

  it("handles external anchor SEP-10 challenge/token exchange and SEP-24 /info", async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/auth?account=GWORKER123")) {
        return new Response(
          JSON.stringify({
            transaction: "AAAA_CHALLENGE_XDR",
            network_passphrase: "Test SDF Network ; September 2015",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/auth") && init?.method === "POST") {
        return new Response(JSON.stringify({ token: "anchor-jwt-123" }), {
          status: 200,
        });
      }
      if (url.endsWith("/sep24/info")) {
        return new Response(
          JSON.stringify({
            withdraw: {
              USDC: { enabled: true, min_amount: 10, max_amount: 10000 },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const challenge = await requestAnchorSep10Challenge({
      webAuthEndpoint: "https://anchor.example/auth",
      account: "GWORKER123",
      homeDomain: "anchor.example",
      fetchImpl: mockFetch,
    });
    expect(challenge.transaction).toBe("AAAA_CHALLENGE_XDR");

    const { token } = await submitAnchorSep10Challenge({
      webAuthEndpoint: "https://anchor.example/auth",
      transaction: "AAAA_SIGNED_XDR",
      fetchImpl: mockFetch,
    });
    expect(token).toBe("anchor-jwt-123");

    const info = await getSep24Info({
      transferServerUrl: "https://anchor.example/sep24",
      fetchImpl: mockFetch,
    });
    expect(info.withdraw?.USDC?.enabled).toBe(true);
  });

  it("blocks SSRF anchor domains and non-HTTPS/private URLs", () => {
    expect(assertSafeAnchorDomain("testanchor.stellar.org")).toBe("testanchor.stellar.org");
    expect(assertSafeAnchorDomain("https://anchor.example/")).toBe("anchor.example");
    expect(assertSafeHttpsUrl("https://anchor.example/sep24")).toBe(
      "https://anchor.example/sep24",
    );

    for (const bad of [
      "localhost",
      "127.0.0.1",
      "169.254.169.254",
      "[::1]",
      "anchor.internal",
      "http://anchor.example",
      "evil.com/path",
    ]) {
      expect(() => assertSafeAnchorDomain(bad)).toThrow();
    }

    for (const badUrl of [
      "http://anchor.example/sep24",
      "https://127.0.0.1/sep24",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/sep24",
      "https://localhost/sep24",
      "https://user:pass@anchor.example/sep24",
    ]) {
      expect(() => assertSafeHttpsUrl(badUrl)).toThrow();
    }
  });
});

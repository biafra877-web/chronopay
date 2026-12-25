import { describe, expect, it } from "vitest";
import {
  initiateSep24Withdraw,
  initiateSep31Send,
  parseStellarToml,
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
});

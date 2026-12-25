import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { buildSep10Challenge, verifySep10Challenge } from "../src/sep10.js";

describe("SEP-10 Web Authentication", () => {
  it("builds and verifies a client-signed SEP-10 challenge transaction", () => {
    const serverKp = Keypair.random();
    const clientKp = Keypair.random();

    const challenge = buildSep10Challenge({
      serverSecret: serverKp.secret(),
      clientAccount: clientKp.publicKey(),
      homeDomain: "chronopay.dev",
      webAuthDomain: "api.chronopay.dev",
      networkPassphrase: Networks.TESTNET,
      timeoutSeconds: 300,
    });

    const tx = TransactionBuilder.fromXDR(challenge.transaction, Networks.TESTNET);
    tx.sign(clientKp);

    const verified = verifySep10Challenge({
      transactionXdr: tx.toXDR(),
      serverPublicKey: serverKp.publicKey(),
      homeDomain: "chronopay.dev",
      webAuthDomain: "api.chronopay.dev",
      networkPassphrase: Networks.TESTNET,
    });

    expect(verified.clientAccount).toBe(clientKp.publicKey());
    expect(verified.homeDomain).toBe("chronopay.dev");
    expect(verified.nonce.length).toBeGreaterThan(10);
  });

  it("rejects challenge missing client signature", () => {
    const serverKp = Keypair.random();
    const clientKp = Keypair.random();

    const challenge = buildSep10Challenge({
      serverSecret: serverKp.secret(),
      clientAccount: clientKp.publicKey(),
      homeDomain: "chronopay.dev",
      webAuthDomain: "api.chronopay.dev",
      networkPassphrase: Networks.TESTNET,
    });

    expect(() =>
      verifySep10Challenge({
        transactionXdr: challenge.transaction,
        serverPublicKey: serverKp.publicKey(),
        homeDomain: "chronopay.dev",
        webAuthDomain: "api.chronopay.dev",
        networkPassphrase: Networks.TESTNET,
      }),
    ).toThrow(/client signature/i);
  });
});

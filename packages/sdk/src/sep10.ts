import {
  Account,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  type Transaction,
} from "@stellar/stellar-sdk";

export interface Sep10ChallengeParams {
  serverSecret: string;
  clientAccount: string;
  homeDomain: string;
  webAuthDomain: string;
  networkPassphrase: string;
  timeoutSeconds?: number;
}

export interface Sep10ChallengeResult {
  transaction: string;
  networkPassphrase: string;
}

export interface Sep10VerifyParams {
  transactionXdr: string;
  serverPublicKey: string;
  homeDomain: string;
  webAuthDomain: string;
  networkPassphrase: string;
  nowSec?: number;
}

export interface Sep10VerifiedAuth {
  clientAccount: string;
  homeDomain: string;
  nonce: string;
}

/**
 * Builds a SEP-10 Web Authentication challenge transaction (sequence = 0,
 * ManageData `<homeDomain> auth` + `web_auth_domain`), signed by the server.
 */
export function buildSep10Challenge(
  params: Sep10ChallengeParams,
): Sep10ChallengeResult {
  if (!StrKey.isValidEd25519PublicKey(params.clientAccount)) {
    throw new Error("Invalid client Stellar public key");
  }

  const serverKp = Keypair.fromSecret(params.serverSecret);
  const serverAccount = new Account(serverKp.publicKey(), "-1");
  const bytes = new Uint8Array(48);
  globalThis.crypto.getRandomValues(bytes);
  const nonce = btoa(String.fromCharCode(...bytes));
  const timeout = params.timeoutSeconds ?? 300;

  const tx = new TransactionBuilder(serverAccount, {
    fee: "100",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      Operation.manageData({
        name: `${params.homeDomain} auth`,
        value: nonce,
        source: params.clientAccount,
      }),
    )
    .addOperation(
      Operation.manageData({
        name: "web_auth_domain",
        value: params.webAuthDomain,
        source: serverKp.publicKey(),
      }),
    )
    .setTimeout(timeout)
    .build();

  tx.sign(serverKp);
  return {
    transaction: tx.toXDR(),
    networkPassphrase: params.networkPassphrase,
  };
}

/**
 * Verifies a client-signed SEP-10 challenge transaction:
 * - sequence number is "0"
 * - within timebounds
 * - contains expected ManageData operations
 * - valid signatures from both serverPublicKey and clientAccount
 */
export function verifySep10Challenge(
  params: Sep10VerifyParams,
): Sep10VerifiedAuth {
  const tx = TransactionBuilder.fromXDR(
    params.transactionXdr,
    params.networkPassphrase,
  ) as Transaction;

  if (tx.sequence !== "0") {
    throw new Error("SEP-10 challenge transaction must have sequence 0");
  }
  if (tx.source !== params.serverPublicKey) {
    throw new Error("SEP-10 transaction source does not match server key");
  }

  const now = params.nowSec ?? Math.floor(Date.now() / 1000);
  const minTime = Number(tx.timeBounds?.minTime ?? "0");
  const maxTime = Number(tx.timeBounds?.maxTime ?? "0");
  if (maxTime <= 0 || now < minTime || now > maxTime) {
    throw new Error("SEP-10 challenge transaction expired or outside timebounds");
  }

  const authOp = tx.operations.find(
    (op) =>
      op.type === "manageData" && op.name === `${params.homeDomain} auth`,
  );
  if (!authOp || authOp.type !== "manageData" || !authOp.source || !authOp.value) {
    throw new Error("Missing SEP-10 auth ManageData operation");
  }

  const webAuthOp = tx.operations.find(
    (op) => op.type === "manageData" && op.name === "web_auth_domain",
  );
  const decoder = new TextDecoder();
  const webAuthDomainVal = webAuthOp?.type === "manageData" && webAuthOp.value
    ? typeof webAuthOp.value === "string"
      ? webAuthOp.value
      : decoder.decode(webAuthOp.value)
    : "";
  if (webAuthDomainVal !== params.webAuthDomain) {
    throw new Error("Invalid or missing web_auth_domain operation");
  }

  const clientAccount = authOp.source;
  const txHash = tx.hash();
  const serverKp = Keypair.fromPublicKey(params.serverPublicKey);
  const clientKp = Keypair.fromPublicKey(clientAccount);

  const hasServerSig = tx.signatures.some((sig) =>
    serverKp.verify(txHash, sig.signature),
  );
  if (!hasServerSig) {
    throw new Error("Missing valid server signature on SEP-10 challenge");
  }

  const hasClientSig = tx.signatures.some((sig) =>
    clientKp.verify(txHash, sig.signature),
  );
  if (!hasClientSig) {
    throw new Error("Missing valid client signature on SEP-10 challenge");
  }

  const nonceVal =
    typeof authOp.value === "string"
      ? authOp.value
      : decoder.decode(authOp.value);

  return {
    clientAccount,
    homeDomain: params.homeDomain,
    nonce: nonceVal,
  };
}

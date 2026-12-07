import {
  getNetworkDetails,
  requestAccess,
  signMessage as freighterSignMessage,
  signTransaction as freighterSignTransaction,
} from "@stellar/freighter-api";

export interface ConnectedWallet {
  address: string;
  source: "freighter" | "demo";
}

interface LegacyFreighterApi {
  requestAccess?: () => Promise<{ address?: string; error?: unknown } | string>;
  signTransaction?: (
    xdr: string,
    opts?: { networkPassphrase?: string },
  ) => Promise<{ signedTxXdr?: string; error?: unknown } | string>;
  signMessage?: (
    message: string,
    opts?: { address?: string },
  ) => Promise<{ signedMessage?: string | Uint8Array | null; error?: unknown } | string>;
}

const DEMO_ADDRESS =
  "GEMPLOYEE1CHIDICHRONOPAYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";

function extractError(err: unknown): string | null {
  if (!err) return null;
  if (typeof err === "string") return err;
  if (typeof err === "object" && "message" in err && typeof err.message === "string") {
    return err.message;
  }
  return JSON.stringify(err);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export async function connectStellarWallet(
  expectedNetworkPassphrase?: string,
): Promise<ConnectedWallet> {
  const w = window as unknown as { freighterApi?: LegacyFreighterApi };
  let addr = "";

  try {
    const access = await requestAccess();
    const errMsg = extractError(access.error);
    if (errMsg) throw new Error(errMsg);
    addr = access.address;
  } catch (err) {
    if (w.freighterApi?.requestAccess) {
      const res = await w.freighterApi.requestAccess();
      if (typeof res === "string") {
        addr = res;
      } else {
        const errMsg = extractError(res?.error);
        if (errMsg) throw new Error(errMsg);
        addr = res?.address ?? "";
      }
    } else {
      throw err instanceof Error
        ? err
        : new Error("Freighter wallet extension is not installed or unlocked");
    }
  }

  if (!addr) {
    throw new Error("Freighter did not return a public key");
  }

  if (expectedNetworkPassphrase) {
    try {
      const net = await getNetworkDetails();
      if (!net.error && net.networkPassphrase && net.networkPassphrase !== expectedNetworkPassphrase) {
        throw new Error(
          `Freighter network mismatch: wallet is on "${net.network || net.networkPassphrase}", expected "${expectedNetworkPassphrase}".`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Freighter network mismatch")) {
        throw err;
      }
    }
  }

  return { address: addr, source: "freighter" };
}

export function connectDemoWallet(): ConnectedWallet {
  return { address: DEMO_ADDRESS, source: "demo" };
}

export async function signSorobanTransaction(
  xdr: string,
  networkPassphrase: string,
  address?: string,
): Promise<string> {
  const w = window as unknown as { freighterApi?: LegacyFreighterApi };

  try {
    const res = await freighterSignTransaction(xdr, { networkPassphrase, address });
    const errMsg = extractError(res.error);
    if (errMsg) throw new Error(errMsg);
    if (res.signedTxXdr) return res.signedTxXdr;
  } catch (err) {
    if (w.freighterApi?.signTransaction) {
      const res = await w.freighterApi.signTransaction(xdr, { networkPassphrase });
      if (typeof res === "string") return res;
      const errMsg = extractError(res?.error);
      if (errMsg) throw new Error(errMsg);
      if (res?.signedTxXdr) return res.signedTxXdr;
    }
    throw err instanceof Error ? err : new Error("Freighter transaction signing failed");
  }

  throw new Error("Freighter returned empty XDR");
}

export async function signAuthMessage(
  message: string,
  address: string,
): Promise<string> {
  const w = window as unknown as { freighterApi?: LegacyFreighterApi };

  try {
    const res = await freighterSignMessage(message, { address });
    const errMsg = extractError(res.error);
    if (errMsg) throw new Error(errMsg);
    if (typeof res.signedMessage === "string" && res.signedMessage) {
      return res.signedMessage;
    }
    if (res.signedMessage instanceof Uint8Array) {
      return bytesToBase64(res.signedMessage);
    }
  } catch (err) {
    if (w.freighterApi?.signMessage) {
      const res = await w.freighterApi.signMessage(message, { address });
      if (typeof res === "string") return res;
      const errMsg = extractError(res?.error);
      if (errMsg) throw new Error(errMsg);
      if (typeof res?.signedMessage === "string") return res.signedMessage;
      if (res?.signedMessage instanceof Uint8Array) {
        return bytesToBase64(res.signedMessage);
      }
    }
    throw err instanceof Error ? err : new Error("Freighter message signing failed");
  }

  throw new Error("Freighter returned empty signed message");
}

export function shortAddress(addr: string): string {
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-6)}`;
}

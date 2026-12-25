import crypto from "node:crypto";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "./config.js";

interface ChallengeEntry {
  address: string;
  message: string;
  expiresAt: number;
}

const challenges = new Map<string, ChallengeEntry>();
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_SEC = 24 * 60 * 60;

export function createChallenge(address: string): {
  address: string;
  nonce: string;
  message: string;
  expiresAt: number;
} {
  if (!StrKey.isValidEd25519PublicKey(address)) {
    throw new Error("Invalid Stellar Ed25519 public key");
  }
  const now = Date.now();
  for (const [k, entry] of challenges.entries()) {
    if (now > entry.expiresAt) {
      challenges.delete(k);
    }
  }
  const nonce = crypto.randomBytes(16).toString("hex");
  const expiresAt = now + CHALLENGE_TTL_MS;
  const message = `ChronoPay Auth\nAddress: ${address}\nNonce: ${nonce}\nExpires: ${new Date(expiresAt).toISOString()}`;
  challenges.set(nonce, { address, message, expiresAt });
  return { address, nonce, message, expiresAt };
}

export function issueSessionToken(
  address: string,
  secret: string,
): { token: string; address: string; expiresAt: number } {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const payload = Buffer.from(
    JSON.stringify({ address, exp }),
    "utf8",
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");

  return {
    token: `chronopay.${payload}.${sig}`,
    address,
    expiresAt: exp,
  };
}

export function verifyChallenge(
  params: { address: string; nonce: string; signatureBase64: string },
  secret: string,
): { token: string; address: string; expiresAt: number } {
  const entry = challenges.get(params.nonce);
  if (!entry || entry.address !== params.address) {
    throw new Error("Unknown or mismatched auth challenge");
  }
  challenges.delete(params.nonce);
  if (Date.now() > entry.expiresAt) {
    throw new Error("Auth challenge expired");
  }

  const kp = Keypair.fromPublicKey(params.address);
  const ok = kp.verify(
    Buffer.from(entry.message, "utf8"),
    Buffer.from(params.signatureBase64, "base64"),
  );
  if (!ok) {
    throw new Error("Invalid Ed25519 signature");
  }

  return issueSessionToken(params.address, secret);
}

export function verifyToken(
  token: string,
  secret: string,
): { address: string } | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "chronopay") return null;
  const [, payload, sig] = parts;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as { address?: string; exp?: number };
    if (!parsed.address || !parsed.exp) return null;
    if (Math.floor(Date.now() / 1000) > parsed.exp) return null;
    return { address: parsed.address };
  } catch {
    return null;
  }
}

export function getAuthenticatedAddress(
  request: FastifyRequest,
  config: AppConfig,
): string | null {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  const res = verifyToken(token, config.sessionSecret);
  return res?.address ?? null;
}

export function requireWalletAuth(
  request: FastifyRequest,
  reply: FastifyReply,
  config: AppConfig,
): string | null {
  const addr = getAuthenticatedAddress(request, config);
  if (config.authRequired && !addr) {
    void reply.code(401).send({ error: "unauthorized_wallet_session" });
    return null;
  }
  return addr;
}

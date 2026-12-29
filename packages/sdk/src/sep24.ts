export interface StellarTomlInfo {
  homeDomain: string;
  webAuthEndpoint?: string;
  transferServerSep24?: string;
  directPaymentServer?: string;
  signingKey?: string;
}

export interface Sep24WithdrawRequest {
  transferServerUrl: string;
  assetCode: string;
  account: string;
  jwtToken: string;
  amount?: string;
  extraFields?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

export interface Sep24InteractiveResponse {
  type: "interactive_customer_info_needed";
  url: string;
  id: string;
}

export interface Sep24TransactionStatus {
  id: string;
  kind: "withdrawal" | "deposit";
  status: string;
  amount_in?: string;
  amount_out?: string;
  amount_fee?: string;
  withdraw_anchor_account?: string;
  withdraw_memo?: string;
  withdraw_memo_type?: string;
  stellar_transaction_id?: string;
}

export interface Sep31SendRequest {
  directPaymentServer: string;
  assetCode: string;
  amount: string;
  senderId?: string;
  receiverId?: string;
  fields?: Record<string, unknown>;
  jwtToken: string;
  fetchImpl?: typeof fetch;
}

export interface Sep31SendResponse {
  id: string;
  stellar_account_id: string;
  stellar_memo_type?: string;
  stellar_memo?: string;
}

export interface Sep24InfoAsset {
  enabled: boolean;
  min_amount?: number;
  max_amount?: number;
  fee_fixed?: number;
  fee_percent?: number;
}

export interface Sep24InfoResponse {
  deposit?: Record<string, Sep24InfoAsset>;
  withdraw?: Record<string, Sep24InfoAsset>;
  fee?: { enabled?: boolean };
  features?: { account_creation?: boolean; claimable_balances?: boolean };
}

export interface AnchorSep10ChallengeResponse {
  transaction: string;
  network_passphrase?: string;
}

function isDisallowedHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (!h || !h.includes(".")) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".arpa")
  ) {
    return true;
  }
  // Reject IPv4 literals (including loopback 127.0.0.1, link-local 169.254.169.254, RFC1918)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  // Reject IPv6 literals
  if (h.includes(":") || h.startsWith("[") || h.endsWith("]")) return true;
  return false;
}

export function assertSafeAnchorDomain(homeDomain: string): string {
  const raw = homeDomain.trim();
  if (!raw) throw new Error("Anchor domain is required");
  if (/^http:\/\//i.test(raw)) {
    throw new Error("Insecure http:// anchor domain is not allowed; use HTTPS");
  }
  const domain = raw.replace(/^https:\/\//i, "").replace(/\/+$/, "");
  if (
    !domain ||
    /[\s/@:?#\\]/.test(domain) ||
    isDisallowedHostname(domain) ||
    !/^[a-z0-9.-]+$/i.test(domain)
  ) {
    throw new Error(`Unsafe or invalid anchor domain: ${homeDomain}`);
  }
  return domain;
}

export function assertSafeHttpsUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid anchor URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Anchor URL must use https://: ${rawUrl}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("Anchor URL must not contain credentials");
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error(`Unsafe anchor hostname: ${parsed.hostname}`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

function parseTomlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseStellarToml(
  homeDomain: string,
  tomlText: string,
): StellarTomlInfo {
  const info: StellarTomlInfo = { homeDomain };
  for (const line of tomlText.split(/\r?\n/)) {
    const clean = line.split("#")[0]?.trim();
    if (!clean || !clean.includes("=")) continue;
    const eq = clean.indexOf("=");
    const key = clean.slice(0, eq).trim();
    const val = parseTomlValue(clean.slice(eq + 1));
    if (key === "WEB_AUTH_ENDPOINT") info.webAuthEndpoint = val;
    else if (key === "TRANSFER_SERVER_SEP0024") info.transferServerSep24 = val;
    else if (key === "DIRECT_PAYMENT_SERVER") info.directPaymentServer = val;
    else if (key === "SIGNING_KEY") info.signingKey = val;
  }
  return info;
}

export async function discoverStellarToml(
  homeDomain: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StellarTomlInfo> {
  const domain = assertSafeAnchorDomain(homeDomain);
  const res = await fetchImpl(`https://${domain}/.well-known/stellar.toml`);
  if (!res.ok) {
    throw new Error(`Failed to fetch stellar.toml from ${domain}: ${res.status}`);
  }
  const text = await res.text();
  return parseStellarToml(domain, text);
}

export async function initiateSep24Withdraw(
  params: Sep24WithdrawRequest,
): Promise<Sep24InteractiveResponse> {
  const fetchFn = params.fetchImpl ?? fetch;
  const base = assertSafeHttpsUrl(params.transferServerUrl);
  const body = new URLSearchParams({
    asset_code: params.assetCode,
    account: params.account,
    ...(params.amount ? { amount: params.amount } : {}),
    ...(params.extraFields ?? {}),
  });

  const res = await fetchFn(`${base}/transactions/withdraw/interactive`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.jwtToken}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`SEP-24 withdraw initiation failed (${res.status}): ${errText}`);
  }
  return (await res.json()) as Sep24InteractiveResponse;
}

export async function getSep24Transaction(params: {
  transferServerUrl: string;
  id: string;
  jwtToken: string;
  fetchImpl?: typeof fetch;
}): Promise<Sep24TransactionStatus> {
  const fetchFn = params.fetchImpl ?? fetch;
  const base = assertSafeHttpsUrl(params.transferServerUrl);
  const res = await fetchFn(
    `${base}/transaction?id=${encodeURIComponent(params.id)}`,
    {
      headers: { Authorization: `Bearer ${params.jwtToken}` },
    },
  );
  if (!res.ok) {
    throw new Error(`SEP-24 transaction lookup failed (${res.status})`);
  }
  const data = (await res.json()) as { transaction: Sep24TransactionStatus };
  return data.transaction;
}

export async function initiateSep31Send(
  params: Sep31SendRequest,
): Promise<Sep31SendResponse> {
  const fetchFn = params.fetchImpl ?? fetch;
  const base = assertSafeHttpsUrl(params.directPaymentServer);
  const res = await fetchFn(`${base}/transactions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.jwtToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      asset_code: params.assetCode,
      amount: params.amount,
      sender_id: params.senderId,
      receiver_id: params.receiverId,
      fields: params.fields ?? {},
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`SEP-31 send failed (${res.status}): ${errText}`);
  }
  return (await res.json()) as Sep31SendResponse;
}

export async function getSep24Info(params: {
  transferServerUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<Sep24InfoResponse> {
  const fetchFn = params.fetchImpl ?? fetch;
  const base = assertSafeHttpsUrl(params.transferServerUrl);
  const res = await fetchFn(`${base}/info`);
  if (!res.ok) {
    throw new Error(`SEP-24 /info lookup failed (${res.status})`);
  }
  return (await res.json()) as Sep24InfoResponse;
}

export async function requestAnchorSep10Challenge(params: {
  webAuthEndpoint: string;
  account: string;
  homeDomain?: string;
  memo?: string;
  fetchImpl?: typeof fetch;
}): Promise<AnchorSep10ChallengeResponse> {
  const fetchFn = params.fetchImpl ?? fetch;
  const base = assertSafeHttpsUrl(params.webAuthEndpoint);
  const qs = new URLSearchParams({
    account: params.account,
    ...(params.homeDomain ? { home_domain: params.homeDomain } : {}),
    ...(params.memo ? { memo: params.memo } : {}),
  });
  const res = await fetchFn(`${base}?${qs.toString()}`);
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anchor SEP-10 challenge request failed (${res.status}): ${errText}`);
  }
  return (await res.json()) as AnchorSep10ChallengeResponse;
}

export async function submitAnchorSep10Challenge(params: {
  webAuthEndpoint: string;
  transaction: string;
  fetchImpl?: typeof fetch;
}): Promise<{ token: string }> {
  const fetchFn = params.fetchImpl ?? fetch;
  const base = assertSafeHttpsUrl(params.webAuthEndpoint);
  const res = await fetchFn(base, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transaction: params.transaction }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anchor SEP-10 token exchange failed (${res.status}): ${errText}`);
  }
  return (await res.json()) as { token: string };
}

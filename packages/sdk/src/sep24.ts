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
  const domain = homeDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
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
  const base = params.transferServerUrl.replace(/\/+$/, "");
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
  const base = params.transferServerUrl.replace(/\/+$/, "");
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
  const base = params.directPaymentServer.replace(/\/+$/, "");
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

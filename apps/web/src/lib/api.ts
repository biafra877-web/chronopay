export interface Employer {
  id: number;
  chain_employer_id?: number | null;
  owner: string;
  name: string;
  jurisdiction: string;
  deposited: string;
  reserved: string;
  tax_withheld: string;
  yield_principal?: string;
  yield_earned?: string;
  yield_updated_at?: number;
  kyb_status?: string;
  kyb_hash?: string;
  active: number;
}

export interface StreamAccrual {
  elapsedSecs: number;
  grossAccrued: string;
  taxAccrued: string;
  netAccrued: string;
  unlockedNet: string;
  withdrawableNet: string;
}

export interface PayrollStream {
  id: number;
  employer_id: number;
  employer_address: string;
  employee_name: string;
  employee_country: string;
  employee_address: string;
  rate_per_second: string;
  start_time: number;
  end_time: number;
  withholding_bps: number;
  ewa_cap_bps: number;
  total_allocation: string;
  net_withdrawn: string;
  tax_accounted: string;
  status: "Active" | "Reconciled" | "Cancelled";
  accrual: StreamAccrual;
}

export interface Withdrawal {
  id: number;
  stream_id: number;
  employee_address: string;
  requested_net: string;
  payout: string;
  fee: string;
  tx_hash: string;
  mode: string;
  created_at: number;
}

export interface Reconciliation {
  id: number;
  stream_id: number;
  employee_address: string;
  final_net_paid: string;
  tax_withheld: string;
  status: string;
  created_at: number;
}

export interface ChainEvent {
  id: number;
  ledger: number;
  contract_id: string;
  event_type: string;
  payload_json: string;
  created_at: number;
}

export interface DashboardStats {
  activeStreams: number;
  totalStreams: number;
  withdrawalCount: number;
  totalDepositedStroops: string;
  totalReservedStroops: string;
  totalSurplusStroops: string;
  totalWithdrawnStroops: string;
  totalAvailableNowStroops: string;
  totalTaxWithheldStroops: string;
  networkPassphrase: string;
  tokenSymbol: string;
  authRequired?: boolean;
  employerRegistryContractId?: string;
  payrollTreasuryContractId?: string;
  indexer: {
    mode: "soroban-rpc" | "sandbox";
    running: boolean;
    lastLedger: number;
    treasuryContractId: string;
  };
}

const AUTH_TOKEN_KEY = "chronopay_auth_token";

export function getAuthToken(): string | null {
  try {
    return window.sessionStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  try {
    if (token) {
      window.sessionStorage.setItem(AUTH_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(AUTH_TOKEN_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const res = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error ? JSON.stringify(err.error) : res.statusText);
  }
  return res.json() as Promise<T>;
}

export const api = {
  authChallenge: (address: string) =>
    requestJson<{ address: string; nonce: string; message: string; expiresAt: number }>(
      "/api/auth/challenge",
      { method: "POST", body: JSON.stringify({ address }) },
    ),
  authVerify: (payload: { address: string; nonce: string; signatureBase64: string }) =>
    requestJson<{ token: string; address: string; expiresAt: number }>(
      "/api/auth/verify",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  getStats: () => requestJson<DashboardStats>("/api/stats"),
  getEmployers: () => requestJson<{ employers: Employer[] }>("/api/employers"),
  registerEmployer: (payload: { owner: string; name: string; jurisdiction: string }) =>
    requestJson<{ employer: Employer }>("/api/employers", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  fundEmployer: (id: number, amountStroops: string) =>
    requestJson<{ employer: Employer }>(`/api/employers/${id}/fund`, {
      method: "POST",
      body: JSON.stringify({ amountStroops }),
    }),
  withdrawSurplus: (id: number, amountStroops: string) =>
    requestJson<{ employer: Employer }>(`/api/employers/${id}/withdraw-surplus`, {
      method: "POST",
      body: JSON.stringify({ amountStroops }),
    }),
  remitTax: (id: number, payload: { recipient: string; amountStroops: string }) =>
    requestJson<{ employer: Employer }>(`/api/employers/${id}/remit-tax`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deployYield: (id: number, amountStroops: string) =>
    requestJson<{ employer: Employer }>(`/api/employers/${id}/yield/deploy`, {
      method: "POST",
      body: JSON.stringify({ amountStroops }),
    }),
  recallYield: (id: number, amountStroops: string) =>
    requestJson<{ employer: Employer }>(`/api/employers/${id}/yield/recall`, {
      method: "POST",
      body: JSON.stringify({ amountStroops }),
    }),
  harvestYield: (id: number, recipient?: string) =>
    requestJson<{ employer: Employer; harvested: string }>(
      `/api/employers/${id}/yield/harvest`,
      {
        method: "POST",
        body: JSON.stringify(recipient ? { recipient } : {}),
      },
    ),
  getStreams: () => requestJson<{ streams: PayrollStream[] }>("/api/streams"),
  createStream: (payload: {
    employerId: number;
    employeeName: string;
    employeeCountry: string;
    employeeAddress: string;
    monthlyUsdc: number;
    periodDays: number;
    withholdingBps: number;
    ewaCapBps: number;
  }) =>
    requestJson<{ stream: PayrollStream }>("/api/streams", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  withdrawEarned: (streamId: number, requestedNetStroops?: string) =>
    requestJson<{ withdrawal: Withdrawal; stream: PayrollStream }>(
      `/api/streams/${streamId}/withdraw`,
      {
        method: "POST",
        body: JSON.stringify(requestedNetStroops ? { requestedNetStroops } : {}),
      },
    ),
  reconcileStream: (streamId: number, forceEnd = false) =>
    requestJson<{ stream: PayrollStream }>(`/api/streams/${streamId}/reconcile`, {
      method: "POST",
      body: JSON.stringify({ forceEnd }),
    }),
  batchReconcileStreams: (streamIds: number[], forceEnd = false) =>
    requestJson<{ reconciledIds: number[]; totalFinalNetPaidStroops: string }>(
      "/api/streams/batch-reconcile",
      {
        method: "POST",
        body: JSON.stringify({ streamIds, forceEnd }),
      },
    ),
  cancelStream: (streamId: number) =>
    requestJson<{ stream: PayrollStream }>(`/api/streams/${streamId}/cancel`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  getComplianceJson: () =>
    requestJson<{ summary: Record<string, unknown>; records: unknown[] }>(
      "/api/compliance/export?format=json",
    ),
  downloadComplianceFile: async (format: "csv" | "json") => {
    const token = getAuthToken();
    const res = await fetch(`/api/compliance/export?format=${format}`, {
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error ? JSON.stringify(err.error) : res.statusText);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `chronopay-compliance.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  getWithdrawals: () => requestJson<{ withdrawals: Withdrawal[] }>("/api/withdrawals"),
  getReconciliations: () =>
    requestJson<{ reconciliations: Reconciliation[] }>("/api/reconciliations"),
  getEvents: () => requestJson<{ events: ChainEvent[] }>("/api/events"),
  prepareRegisterEmployer: (payload: {
    owner: string;
    name: string;
    jurisdiction: string;
    metadataUri?: string;
  }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-register-employer",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareUpdateEmployer: (payload: {
    owner: string;
    employerId: number;
    name: string;
    jurisdiction: string;
    metadataUri?: string;
  }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-update-employer",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareSetEmployerStatus: (payload: {
    caller: string;
    employerId: number;
    active: boolean;
  }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-set-employer-status",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareVerifyEmployer: (payload: {
    caller: string;
    employerId: number;
    kybStatus: "Pending" | "Verified" | "Rejected" | "Suspended";
    kybHash?: string;
  }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-verify-employer",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareFund: (payload: { employer: string; token?: string; amountStroops: string }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>("/api/tx/prepare-fund", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  prepareWithdrawSurplus: (payload: {
    employer: string;
    token?: string;
    amountStroops: string;
  }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-withdraw-surplus",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareRemitTax: (payload: {
    employer: string;
    token?: string;
    recipient: string;
    amountStroops: string;
  }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-remit-tax",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareCreateStream: (payload: {
    employer: string;
    employee: string;
    token?: string;
    employeeName?: string;
    employeeCountry?: string;
    monthlyUsdc: number;
    periodDays: number;
    withholdingBps: number;
    ewaCapBps: number;
  }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-create-stream",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareWithdraw: (payload: {
    employee: string;
    streamId: number;
    requestedNetStroops?: string;
  }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-withdraw",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareReconcile: (payload: { caller: string; streamId: number }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-reconcile",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareCancel: (payload: { employer: string; streamId: number }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-cancel",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareSetYieldVault: (payload: { admin: string; token?: string; vault: string | null }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-set-yield-vault",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareDeployYield: (payload: { employer: string; token?: string; amountStroops: string }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-deploy-yield",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareRecallYield: (payload: { employer: string; token?: string; amountStroops: string }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-recall-yield",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareHarvestYield: (payload: { employer: string; token?: string; recipient: string }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-harvest-yield",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareCreateStreamsBatch: (payload: {
    employer: string;
    token?: string;
    streams: Array<{
      employee: string;
      employeeName?: string;
      employeeCountry?: string;
      monthlyUsdc: number;
      periodDays: number;
      withholdingBps: number;
      ewaCapBps: number;
    }>;
  }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-create-streams-batch",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  prepareReconcileStreamsBatch: (payload: { caller: string; streamIds: number[] }) =>
    requestJson<{ xdr: string; networkPassphrase: string }>(
      "/api/tx/prepare-reconcile-streams-batch",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  submitTx: (signedXdr: string) =>
    requestJson<{ hash: string; status: string; ledger?: number }>("/api/tx/submit", {
      method: "POST",
      headers: {
        "Idempotency-Key": globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
      },
      body: JSON.stringify({ signedXdr }),
    }),
  discoverAnchorToml: (domain: string) =>
    requestJson<{
      homeDomain: string;
      webAuthEndpoint?: string;
      transferServerSep24?: string;
      directPaymentServer?: string;
      signingKey?: string;
    }>(`/api/anchors/toml?domain=${encodeURIComponent(domain)}`),
  initiateSep24Withdraw: (payload: {
    anchorDomain: string;
    assetCode: string;
    account: string;
    jwtToken: string;
    amount?: string;
  }) =>
    requestJson<{ type: string; url: string; id: string }>(
      "/api/anchors/sep24/withdraw",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  getAnchorSep24Info: (domain: string) =>
    requestJson<{
      withdraw?: Record<
        string,
        { enabled: boolean; min_amount?: number; max_amount?: number }
      >;
    }>(`/api/anchors/sep24/info?domain=${encodeURIComponent(domain)}`),
  requestAnchorSep10Challenge: (payload: {
    anchorDomain: string;
    account: string;
  }) =>
    requestJson<{
      transaction: string;
      networkPassphrase: string;
      webAuthEndpoint: string;
    }>("/api/anchors/sep10/challenge", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  exchangeAnchorSep10Token: (payload: {
    anchorDomain: string;
    signedTransaction: string;
  }) =>
    requestJson<{ token: string }>("/api/anchors/sep10/token", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getAnchorSep24Transaction: (params: {
    domain: string;
    id: string;
    jwtToken: string;
  }) =>
    requestJson<{
      transaction: {
        id: string;
        status: string;
        amount_in?: string;
        amount_out?: string;
        amount_fee?: string;
        withdraw_anchor_account?: string;
        withdraw_memo?: string;
      };
    }>(
      `/api/anchors/sep24/transaction?domain=${encodeURIComponent(params.domain)}&id=${encodeURIComponent(params.id)}`,
      { headers: { "x-anchor-token": params.jwtToken } },
    ),
};

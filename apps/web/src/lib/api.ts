export interface Employer {
  id: number;
  chain_employer_id?: number | null;
  owner: string;
  name: string;
  jurisdiction: string;
  deposited: string;
  reserved: string;
  tax_withheld: string;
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
};

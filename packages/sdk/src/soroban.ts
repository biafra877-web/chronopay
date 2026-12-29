import {
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";

export interface SorobanBaseParams {
  rpcUrl: string;
  networkPassphrase: string;
  treasuryContractId: string;
}

export interface RegistryBaseParams {
  rpcUrl: string;
  networkPassphrase: string;
  registryContractId: string;
}

export type KybStatus = "Pending" | "Verified" | "Rejected" | "Suspended";

const KYB_STATUS_CODE: Record<KybStatus, number> = {
  Pending: 0,
  Verified: 1,
  Rejected: 2,
  Suspended: 3,
};

async function prepareContractCall(params: {
  rpcUrl: string;
  networkPassphrase: string;
  sourceAddress: string;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
}): Promise<{ xdr: string }> {
  const server = new rpc.Server(params.rpcUrl);
  const account = await server.getAccount(params.sourceAddress);
  const contract = new Contract(params.contractId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(contract.call(params.method, ...params.args))
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return { xdr: prepared.toXDR() };
}

export async function buildFundTreasuryTx(
  params: SorobanBaseParams & {
    employer: string;
    token: string;
    amount: string | bigint;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employer,
    contractId: params.treasuryContractId,
    method: "fund_treasury",
    args: [
      new Address(params.employer).toScVal(),
      new Address(params.token).toScVal(),
      nativeToScVal(BigInt(params.amount), { type: "i128" }),
    ],
  });
}

export async function buildCreateStreamTx(
  params: SorobanBaseParams & {
    employer: string;
    employee: string;
    token: string;
    ratePerSecond: string | bigint;
    startTime: number;
    endTime: number;
    withholdingBps: number;
    ewaCapBps: number;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employer,
    contractId: params.treasuryContractId,
    method: "create_stream",
    args: [
      new Address(params.employer).toScVal(),
      new Address(params.employee).toScVal(),
      new Address(params.token).toScVal(),
      nativeToScVal(BigInt(params.ratePerSecond), { type: "i128" }),
      nativeToScVal(BigInt(params.startTime), { type: "u64" }),
      nativeToScVal(BigInt(params.endTime), { type: "u64" }),
      nativeToScVal(params.withholdingBps, { type: "u32" }),
      nativeToScVal(params.ewaCapBps, { type: "u32" }),
    ],
  });
}

export interface BatchStreamSpec {
  employee: string;
  ratePerSecond: string | bigint;
  startTime: number;
  endTime: number;
  withholdingBps: number;
  ewaCapBps: number;
}

export async function buildCreateStreamsBatchTx(
  params: SorobanBaseParams & {
    employer: string;
    token: string;
    specs: BatchStreamSpec[];
  },
): Promise<{ xdr: string }> {
  // Soroban #[contracttype] structs encode as ScMap with alphabetically sorted symbol keys
  const specsVec = xdr.ScVal.scvVec(
    params.specs.map((spec) =>
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("employee"),
          val: new Address(spec.employee).toScVal(),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("end_time"),
          val: nativeToScVal(BigInt(spec.endTime), { type: "u64" }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("ewa_cap_bps"),
          val: nativeToScVal(spec.ewaCapBps, { type: "u32" }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("rate_per_second"),
          val: nativeToScVal(BigInt(spec.ratePerSecond), { type: "i128" }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("start_time"),
          val: nativeToScVal(BigInt(spec.startTime), { type: "u64" }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("withholding_bps"),
          val: nativeToScVal(spec.withholdingBps, { type: "u32" }),
        }),
      ]),
    ),
  );

  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employer,
    contractId: params.treasuryContractId,
    method: "create_streams_batch",
    args: [
      new Address(params.employer).toScVal(),
      new Address(params.token).toScVal(),
      specsVec,
    ],
  });
}

export async function buildReconcileStreamsBatchTx(
  params: SorobanBaseParams & {
    caller: string;
    streamIds: Array<number | bigint>;
  },
): Promise<{ xdr: string }> {
  const idsVec = xdr.ScVal.scvVec(
    params.streamIds.map((id) => nativeToScVal(BigInt(id), { type: "u64" })),
  );
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.caller,
    contractId: params.treasuryContractId,
    method: "reconcile_streams_batch",
    args: [idsVec],
  });
}

export async function buildWithdrawEarnedTx(
  params: SorobanBaseParams & {
    employee: string;
    streamId: number | bigint;
    requestedNet: string | bigint;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employee,
    contractId: params.treasuryContractId,
    method: "withdraw_earned",
    args: [
      nativeToScVal(BigInt(params.streamId), { type: "u64" }),
      nativeToScVal(BigInt(params.requestedNet), { type: "i128" }),
    ],
  });
}

export async function buildWithdrawSurplusTx(
  params: SorobanBaseParams & {
    employer: string;
    token: string;
    amount: string | bigint;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employer,
    contractId: params.treasuryContractId,
    method: "withdraw_surplus",
    args: [
      new Address(params.employer).toScVal(),
      new Address(params.token).toScVal(),
      nativeToScVal(BigInt(params.amount), { type: "i128" }),
    ],
  });
}

export async function buildRemitTaxTx(
  params: SorobanBaseParams & {
    employer: string;
    token: string;
    recipient: string;
    amount: string | bigint;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employer,
    contractId: params.treasuryContractId,
    method: "remit_tax",
    args: [
      new Address(params.employer).toScVal(),
      new Address(params.token).toScVal(),
      new Address(params.recipient).toScVal(),
      nativeToScVal(BigInt(params.amount), { type: "i128" }),
    ],
  });
}

export async function buildSetTokenAllowedTx(
  params: SorobanBaseParams & {
    admin: string;
    token: string;
    allowed: boolean;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.admin,
    contractId: params.treasuryContractId,
    method: "set_token_allowed",
    args: [
      new Address(params.token).toScVal(),
      nativeToScVal(params.allowed, { type: "bool" }),
    ],
  });
}

export async function buildSetYieldVaultTx(
  params: SorobanBaseParams & {
    admin: string;
    token: string;
    vault: string | null;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.admin,
    contractId: params.treasuryContractId,
    method: "set_yield_vault",
    args: [
      new Address(params.token).toScVal(),
      params.vault ? new Address(params.vault).toScVal() : xdr.ScVal.scvVoid(),
    ],
  });
}

export async function buildDeployToYieldTx(
  params: SorobanBaseParams & {
    employer: string;
    token: string;
    amount: string | bigint;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employer,
    contractId: params.treasuryContractId,
    method: "deploy_to_yield",
    args: [
      new Address(params.employer).toScVal(),
      new Address(params.token).toScVal(),
      nativeToScVal(BigInt(params.amount), { type: "i128" }),
    ],
  });
}

export async function buildRecallFromYieldTx(
  params: SorobanBaseParams & {
    employer: string;
    token: string;
    amount: string | bigint;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employer,
    contractId: params.treasuryContractId,
    method: "recall_from_yield",
    args: [
      new Address(params.employer).toScVal(),
      new Address(params.token).toScVal(),
      nativeToScVal(BigInt(params.amount), { type: "i128" }),
    ],
  });
}

export async function buildHarvestYieldTx(
  params: SorobanBaseParams & {
    employer: string;
    token: string;
    recipient: string;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employer,
    contractId: params.treasuryContractId,
    method: "harvest_yield",
    args: [
      new Address(params.employer).toScVal(),
      new Address(params.token).toScVal(),
      new Address(params.recipient).toScVal(),
    ],
  });
}

export async function buildReconcileStreamTx(
  params: SorobanBaseParams & { caller: string; streamId: number | bigint },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.caller,
    contractId: params.treasuryContractId,
    method: "reconcile_stream",
    args: [nativeToScVal(BigInt(params.streamId), { type: "u64" })],
  });
}

export async function buildCancelStreamTx(
  params: SorobanBaseParams & { employer: string; streamId: number | bigint },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.employer,
    contractId: params.treasuryContractId,
    method: "cancel_stream",
    args: [nativeToScVal(BigInt(params.streamId), { type: "u64" })],
  });
}

export async function buildRegisterEmployerTx(
  params: RegistryBaseParams & {
    owner: string;
    name: string;
    jurisdiction: string;
    metadataUri: string;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.owner,
    contractId: params.registryContractId,
    method: "register_employer",
    args: [
      new Address(params.owner).toScVal(),
      nativeToScVal(params.name, { type: "string" }),
      nativeToScVal(params.jurisdiction, { type: "string" }),
      nativeToScVal(params.metadataUri, { type: "string" }),
    ],
  });
}

export async function buildUpdateEmployerTx(
  params: RegistryBaseParams & {
    owner: string;
    employerId: number | bigint;
    name: string;
    jurisdiction: string;
    metadataUri: string;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.owner,
    contractId: params.registryContractId,
    method: "update_employer",
    args: [
      nativeToScVal(BigInt(params.employerId), { type: "u64" }),
      nativeToScVal(params.name, { type: "string" }),
      nativeToScVal(params.jurisdiction, { type: "string" }),
      nativeToScVal(params.metadataUri, { type: "string" }),
    ],
  });
}

export async function buildVerifyEmployerTx(
  params: RegistryBaseParams & {
    caller: string;
    employerId: number | bigint;
    kybStatus: KybStatus;
    kybHash: string;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.caller,
    contractId: params.registryContractId,
    method: "verify_employer",
    args: [
      new Address(params.caller).toScVal(),
      nativeToScVal(BigInt(params.employerId), { type: "u64" }),
      nativeToScVal(KYB_STATUS_CODE[params.kybStatus], { type: "u32" }),
      nativeToScVal(params.kybHash, { type: "string" }),
    ],
  });
}

export async function buildSetEmployerStatusTx(
  params: RegistryBaseParams & {
    caller: string;
    employerId: number | bigint;
    active: boolean;
  },
): Promise<{ xdr: string }> {
  return prepareContractCall({
    rpcUrl: params.rpcUrl,
    networkPassphrase: params.networkPassphrase,
    sourceAddress: params.caller,
    contractId: params.registryContractId,
    method: "set_employer_status",
    args: [
      new Address(params.caller).toScVal(),
      nativeToScVal(BigInt(params.employerId), { type: "u64" }),
      nativeToScVal(params.active, { type: "bool" }),
    ],
  });
}

export async function submitSignedTx(params: {
  rpcUrl: string;
  networkPassphrase: string;
  signedXdr: string;
  maxPolls?: number;
}): Promise<{ hash: string; status: string; ledger?: number }> {
  const server = new rpc.Server(params.rpcUrl);
  const tx = TransactionBuilder.fromXDR(params.signedXdr, params.networkPassphrase);
  const sendRes = await server.sendTransaction(tx);
  if (sendRes.status === "ERROR") {
    throw new Error(`Soroban sendTransaction failed: ${JSON.stringify(sendRes.errorResult)}`);
  }

  const maxPolls = params.maxPolls ?? 20;
  for (let i = 0; i < maxPolls; i++) {
    const res = await server.getTransaction(sendRes.hash);
    if (res.status === "SUCCESS") {
      return { hash: sendRes.hash, status: res.status, ledger: res.ledger };
    }
    if (res.status === "FAILED") {
      throw new Error(`Transaction ${sendRes.hash} failed on-chain`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  return { hash: sendRes.hash, status: "PENDING" };
}

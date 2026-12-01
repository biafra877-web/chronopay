import {
  Address,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
} from "@stellar/stellar-sdk";

export interface SorobanBaseParams {
  rpcUrl: string;
  networkPassphrase: string;
  treasuryContractId: string;
}

export async function buildFundTreasuryTx(
  params: SorobanBaseParams & { employer: string; amount: string | bigint },
): Promise<{ xdr: string }> {
  const server = new rpc.Server(params.rpcUrl);
  const account = await server.getAccount(params.employer);
  const contract = new Contract(params.treasuryContractId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      contract.call(
        "fund_treasury",
        new Address(params.employer).toScVal(),
        nativeToScVal(BigInt(params.amount), { type: "i128" }),
      ),
    )
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return { xdr: prepared.toXDR() };
}

export async function buildCreateStreamTx(
  params: SorobanBaseParams & {
    employer: string;
    employee: string;
    ratePerSecond: string | bigint;
    startTime: number;
    endTime: number;
    withholdingBps: number;
    ewaCapBps: number;
  },
): Promise<{ xdr: string }> {
  const server = new rpc.Server(params.rpcUrl);
  const account = await server.getAccount(params.employer);
  const contract = new Contract(params.treasuryContractId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      contract.call(
        "create_stream",
        new Address(params.employer).toScVal(),
        new Address(params.employee).toScVal(),
        nativeToScVal(BigInt(params.ratePerSecond), { type: "i128" }),
        nativeToScVal(BigInt(params.startTime), { type: "u64" }),
        nativeToScVal(BigInt(params.endTime), { type: "u64" }),
        nativeToScVal(params.withholdingBps, { type: "u32" }),
        nativeToScVal(params.ewaCapBps, { type: "u32" }),
      ),
    )
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return { xdr: prepared.toXDR() };
}

export async function buildWithdrawEarnedTx(
  params: SorobanBaseParams & {
    employee: string;
    streamId: number | bigint;
    requestedNet: string | bigint;
  },
): Promise<{ xdr: string }> {
  const server = new rpc.Server(params.rpcUrl);
  const account = await server.getAccount(params.employee);
  const contract = new Contract(params.treasuryContractId);

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: params.networkPassphrase,
  })
    .addOperation(
      contract.call(
        "withdraw_earned",
        nativeToScVal(BigInt(params.streamId), { type: "u64" }),
        nativeToScVal(BigInt(params.requestedNet), { type: "i128" }),
      ),
    )
    .setTimeout(120)
    .build();

  const prepared = await server.prepareTransaction(tx);
  return { xdr: prepared.toXDR() };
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

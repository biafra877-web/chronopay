#!/usr/bin/env bash
set -euo pipefail

NETWORK="${STELLAR_NETWORK:-testnet}"
SOURCE_ACCOUNT="${STELLAR_SOURCE_ACCOUNT:-alice}"
TOKEN_ID="${USDC_TOKEN_ID:-}"
FEE_COLLECTOR="${CHRONOPAY_FEE_COLLECTOR:-}"
FEE_BPS="${CHRONOPAY_FEE_BPS:-50}"

echo "==> Funding $SOURCE_ACCOUNT on $NETWORK (if needed)..."
stellar keys fund "$SOURCE_ACCOUNT" --network "$NETWORK" >/dev/null 2>&1 || true

if [[ -z "$TOKEN_ID" ]]; then
  TOKEN_ID="$(stellar contract id asset --asset native --network "$NETWORK")"
fi

echo "==> Building Soroban WASM contracts..."
stellar contract build

ADMIN_ADDR="$(stellar keys address "$SOURCE_ACCOUNT")"
if [[ -z "$FEE_COLLECTOR" ]]; then
  FEE_COLLECTOR="$ADMIN_ADDR"
fi

echo "==> Deploying employer-registry to $NETWORK..."
EMPLOYER_REGISTRY_ID="$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/employer_registry.wasm \
  --source "$SOURCE_ACCOUNT" \
  --network "$NETWORK")"

echo "==> Initializing employer-registry ($EMPLOYER_REGISTRY_ID)..."
stellar contract invoke \
  --id "$EMPLOYER_REGISTRY_ID" \
  --source "$SOURCE_ACCOUNT" \
  --network "$NETWORK" \
  -- initialize --admin "$ADMIN_ADDR" --require_kyb "${REQUIRE_KYB:-true}"

echo "==> Deploying payroll-treasury to $NETWORK..."
PAYROLL_TREASURY_ID="$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/payroll_treasury.wasm \
  --source "$SOURCE_ACCOUNT" \
  --network "$NETWORK")"

echo "==> Initializing payroll-treasury ($PAYROLL_TREASURY_ID)..."
stellar contract invoke \
  --id "$PAYROLL_TREASURY_ID" \
  --source "$SOURCE_ACCOUNT" \
  --network "$NETWORK" \
  -- initialize \
  --admin "$ADMIN_ADDR" \
  --default_token "$TOKEN_ID" \
  --fee_collector "$FEE_COLLECTOR" \
  --fee_bps "$FEE_BPS" \
  --employer_registry "\"$EMPLOYER_REGISTRY_ID\""

echo ""
echo "✅ ChronoPay Testnet Deployment Complete!"
echo "EMPLOYER_REGISTRY_CONTRACT_ID=$EMPLOYER_REGISTRY_ID"
echo "PAYROLL_TREASURY_CONTRACT_ID=$PAYROLL_TREASURY_ID"
echo "TOKEN_CONTRACT_ID=$TOKEN_ID"

/**
 * Celengan end-to-end proof on the hand-rolled local cluster
 * (scripts/cluster-up.sh). Drives the real app core (src/celengan.ts)
 * through: fund → create goal (Lock) → dashboard → partial Claim →
 * Cancel after grace → full Claim at maturity. Every tx hash logged.
 *
 * Run: cd off-chain && npx tsx scripts/e2e-local.mts
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import {
  DEFAULT_PROTOCOL_PARAMETERS,
  OgmiosProvider,
  MeshWallet,
  type UTxO,
} from "@meshsdk/core";
import { Celengan, GoalStore, lovelaceToAda } from "../src/celengan.js";

const ROOT = new URL("../../", import.meta.url).pathname;
const D = `${ROOT}e2e-local`;
const CLI = `${process.env.HOME}/.yaci-cli/cardano-node/bin/cardano-cli`;
const env = { ...process.env, CARDANO_NODE_SOCKET_PATH: `${D}/node.socket` };
const cli = (...args: string[]) =>
  execFileSync(CLI, args, { env, encoding: "utf8" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) =>
  console.log(new Date().toISOString().slice(11, 19), ...a);

/** Minimal IFetcher over cardano-cli queries (local cluster only). */
class CliFetcher {
  async fetchAddressUTxOs(address: string): Promise<UTxO[]> {
    const out = cli(
      "conway", "query", "utxo", "--address", address,
      "--testnet-magic", "42", "--output-json",
    );
    const parsed = JSON.parse(out) as Record<string, {
      address: string;
      value: Record<string, number>;
      inlineDatumRaw?: string;
    }>;
    return Object.entries(parsed).map(([ref, v]) => {
      const [txHash, idx] = ref.split("#");
      return {
        input: { txHash, outputIndex: Number(idx) },
        output: {
          address: v.address,
          amount: Object.entries(v.value).map(([unit, q]) => ({
            unit: unit === "lovelace" ? "lovelace" : unit,
            quantity: String(q),
          })),
          ...(v.inlineDatumRaw ? { plutusData: v.inlineDatumRaw } : {}),
        },
      } as UTxO;
    });
  }
  async fetchProtocolParameters() {
    const p = JSON.parse(
      cli("conway", "query", "protocol-parameters", "--testnet-magic", "42"),
    );
    return {
      ...DEFAULT_PROTOCOL_PARAMETERS,
      minFeeA: p.txFeePerByte,
      minFeeB: p.txFeeFixed,
      maxTxSize: p.maxTxSize,
      maxValSize: p.maxValueSize,
      keyDeposit: p.stakeAddressDeposit,
      poolDeposit: p.stakePoolDeposit,
      priceMem: p.executionUnitPrices.priceMemory,
      priceStep: p.executionUnitPrices.priceSteps,
      maxTxExMem: p.maxTxExecutionUnits.memory,
      maxTxExSteps: p.maxTxExecutionUnits.steps,
      coinsPerUtxoSize: p.utxoCostPerByte,
      collateralPercent: p.collateralPercentage,
      maxCollateralInputs: p.maxCollateralInputs,
      costModels: p.costModels,
    };
  }
  // Unused IFetcher surface — the builder only needs the two above here.
  async fetchAccountInfo() { throw new Error("n/a"); }
  async fetchAssetAddresses() { return []; }
  async fetchAssetMetadata() { throw new Error("n/a"); }
  async fetchBlockInfo() { throw new Error("n/a"); }
  async fetchCollectionAssets() { return []; }
  async fetchHandle() { throw new Error("n/a"); }
  async fetchHandleAddress() { throw new Error("n/a"); }
  async fetchProtocolParametersCached() { return this.fetchProtocolParameters(); }
  async fetchTxInfo() { throw new Error("n/a"); }
  async fetchUTxOs(txHash: string, index?: number): Promise<UTxO[]> {
    const out = cli(
      "conway", "query", "utxo", "--whole-utxo",
      "--testnet-magic", "42", "--output-json",
    );
    const parsed = JSON.parse(out) as Record<string, {
      address: string;
      value: Record<string, number>;
      inlineDatumRaw?: string;
    }>;
    return Object.entries(parsed)
      .filter(([ref]) => ref.startsWith(txHash) &&
        (index === undefined || ref.endsWith(`#${index}`)))
      .map(([ref, v]) => ({
        input: { txHash, outputIndex: Number(ref.split("#")[1]) },
        output: {
          address: v.address,
          amount: Object.entries(v.value).map(([unit, q]) => ({
            unit, quantity: String(q),
          })),
          ...(v.inlineDatumRaw ? { plutusData: v.inlineDatumRaw } : {}),
        },
      }) as UTxO);
  }
  async fetchCostModels() {
    const p = await this.fetchProtocolParameters();
    const cm = p.costModels as Record<string, number[]>;
    return [cm.PlutusV1, cm.PlutusV2, cm.PlutusV3];
  }
}

const submitter = {
  async submitTx(cborHex: string): Promise<string> {
    writeFileSync(
      `${D}/tx.json`,
      JSON.stringify({ type: "Tx ConwayEra", description: "", cborHex }),
    );
    const out = cli(
      "conway", "transaction", "submit", "--tx-file", `${D}/tx.json`,
      "--testnet-magic", "42",
    );
    log("submit:", out.trim());
    return out.trim();
  },
};

async function main() {
  const systemStart = Date.parse(
    readFileSync(`${D}/system-start.txt`, "utf8").trim(),
  );
  const slotConfig = { zeroTime: systemStart, zeroSlot: 0, slotLength: 1000 };
  const fetcher = new CliFetcher();
  const app = new Celengan({
    fetcher: fetcher as never,
    submitter: submitter as never,
    networkId: 0,
    network: "preview",
    customSlotConfig: slotConfig,
    evaluator: new OgmiosProvider('ws://127.0.0.1:1337'),
  });
  log("script address:", app.scriptAddress);

  // Fresh throwaway wallet for the proof (never the preview wallet).
  const mnemonic = MeshWallet.brew() as string[];
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: fetcher as never,
    submitter: submitter as never,
    key: { type: "mnemonic", words: mnemonic },
  });
  const address = await wallet.getChangeAddress();
  log("wallet:", address);

  // Fund from genesis utxo key: 1000 ADA spend + 10 ADA collateral output.
  const genesisAddr = cli(
    "conway", "address", "build",
    "--payment-verification-key-file", `${D}/cluster/utxo-keys/utxo1/utxo.vkey`,
    "--testnet-magic", "42",
  ).trim();
  const genesisUtxos = JSON.parse(
    cli("conway", "query", "utxo", "--address", genesisAddr,
      "--testnet-magic", "42", "--output-json"),
  );
  const [genesisRef] = Object.keys(genesisUtxos);
  cli("conway", "transaction", "build", "--testnet-magic", "42",
    "--tx-in", genesisRef,
    "--tx-out", `${address}+1000000000`,
    "--tx-out", `${address}+10000000`,
    "--change-address", genesisAddr,
    "--out-file", `${D}/fund.raw`);
  cli("conway", "transaction", "sign", "--tx-body-file", `${D}/fund.raw`,
    "--signing-key-file", `${D}/cluster/utxo-keys/utxo1/utxo.skey`,
    "--testnet-magic", "42", "--out-file", `${D}/fund.signed`);
  log("fund:", cli("conway", "transaction", "submit",
    "--tx-file", `${D}/fund.signed`, "--testnet-magic", "42").trim());
  await sleep(10_000);
  let utxos = await fetcher.fetchAddressUTxOs(address);
  log("funded utxos:", utxos.map((u) => u.output.amount[0].quantity));
  const collateral = utxos.find(
    (u) => u.output.amount[0].quantity === "10000000",
  )!;
  const spend = utxos.filter((u) => u !== collateral);

  const store = new GoalStore("e2e.goals");
  const t0 = Date.now();

  // Goal 1: 50 ADA, target +120s. Goal 2: 10 ADA, target +30s, grace +60s.
  const g1 = await app.buildCreateGoalTx({
    ownerAddress: address,
    input: { name: "Dana darurat", amountAda: 50, targetTime: t0 + 180_000 },
    utxos: spend,
    now: t0,
  });
  const g1Hash = await submitter.submitTx(await wallet.signTx(g1.unsignedTx));
  log("LOCK goal1 tx:", g1Hash);
  await sleep(10_000);

  utxos = await fetcher.fetchAddressUTxOs(address);
  const g2 = await app.buildCreateGoalTx({
    ownerAddress: address,
    input: {
      name: "Laptop baru", amountAda: 10, targetTime: t0 + 30_000,
      graceDays: 60 / 86_400,
    },
    utxos: utxos.filter(
      (u) => u.output.amount[0].quantity !== "10000000",
    ),
    now: Date.now(),
  });
  const g2Hash = await submitter.submitTx(await wallet.signTx(g2.unsignedTx));
  log("LOCK goal2 tx:", g2Hash);
  await sleep(10_000);

  // Dashboard: both goals visible; names joined from the store once we
  // record them (in the app this happens right after signing).
  let goals = await app.listGoals(address, store);
  for (const g of goals)
    store.put({
      utxoRef: g.utxoRef,
      name: g.totalLovelace === 50_000_000n ? "Dana darurat" : "Laptop baru",
      createdAt: t0, network: "local",
    });
  goals = await app.listGoals(address, store);
  for (const g of goals)
    log(`dashboard: ${g.name} locked=${lovelaceToAda(g.lockedLovelace)} ADA ` +
      `claimable=${lovelaceToAda(g.claimableLovelace)} progress=${g.progressPct}% ${g.status}`);
  if (goals.length !== 2) throw new Error(`expected 2 goals, got ${goals.length}`);

  // Wait until goal2 is recoverable (t0+90s) and goal1 ~75% vested.
  const wait1 = t0 + 130_000 - Date.now();
  if (wait1 > 0) { log(`waiting ${Math.round(wait1 / 1000)}s…`); await sleep(wait1); }

  goals = await app.listGoals(address, store);
  const goal2 = goals.find((g) => g.name === "Laptop baru")!;
  const goal1 = goals.find((g) => g.name === "Dana darurat")!;
  log(`goal2 status=${goal2.status}, goal1 claimable=${lovelaceToAda(goal1.claimableLovelace)} ADA`);

  // Cancel goal2 (forgotten-goal recovery after grace).
  utxos = await fetcher.fetchAddressUTxOs(address);
  const cancelTx = await app.buildRecoverGoalTx({
    ownerAddress: address, goal: goal2,
    utxos: utxos.filter((u) => u.output.amount[0].quantity !== "10000000"),
    collateralUtxo: collateral,
  });
  log("CANCEL goal2 tx:", await submitter.submitTx(await wallet.signTx(cancelTx)));
  await sleep(10_000);

  // Partial claim goal1.
  goals = await app.listGoals(address, store);
  const g1Now = goals.find((g) => g.name === "Dana darurat")!;
  utxos = await fetcher.fetchAddressUTxOs(address);
  const claimTx = await app.buildClaimGoalTx({
    ownerAddress: address, goal: g1Now,
    utxos: utxos.filter((u) => u.output.amount[0].quantity !== "10000000"),
    collateralUtxo: collateral,
  });
  log("PARTIAL CLAIM goal1 tx:", await submitter.submitTx(await wallet.signTx(claimTx)));
  await sleep(10_000);
  goals = await app.listGoals(address, store);
  // Continuation UTxO has a new ref; re-attach the name (the web app
  // does this via its pending-names store right after signing).
  for (const g of goals)
    if (g.totalLovelace === 50_000_000n)
      store.put({ utxoRef: g.utxoRef, name: "Dana darurat", createdAt: t0, network: "local" });
  goals = await app.listGoals(address, store);
  for (const g of goals)
    log(`after partial: ${g.name} locked=${lovelaceToAda(g.lockedLovelace)} claimable=${lovelaceToAda(g.claimableLovelace)} ${g.status}`);

  // Wait for maturity, full claim.
  const wait2 = t0 + 228_000 - Date.now();
  if (wait2 > 0) { log(`waiting ${Math.round(wait2 / 1000)}s for maturity…`); await sleep(wait2); }
  goals = await app.listGoals(address, store);
  const g1Mat = goals.find((g) => g.name === "Dana darurat")!;
  log(`matured: status=${g1Mat.status} claimable=${lovelaceToAda(g1Mat.claimableLovelace)} locked=${lovelaceToAda(g1Mat.lockedLovelace)}`);
  utxos = await fetcher.fetchAddressUTxOs(address);
  const fullTx = await app.buildClaimGoalTx({
    ownerAddress: address, goal: g1Mat,
    utxos: utxos.filter((u) => u.output.amount[0].quantity !== "10000000"),
    collateralUtxo: collateral,
  });
  log("FULL CLAIM goal1 tx:", await submitter.submitTx(await wallet.signTx(fullTx)));
  await sleep(10_000);
  goals = await app.listGoals(address, store);
  log("goals remaining at script:", goals.length);
  utxos = await fetcher.fetchAddressUTxOs(address);
  const balance = utxos.reduce(
    (s, u) => s + BigInt(u.output.amount[0].quantity), 0n);
  log("final wallet balance ADA:", lovelaceToAda(balance));
  if (goals.length !== 0) throw new Error("script UTxOs remain — proof incomplete");
  log("E2E PROOF COMPLETE: lock → dashboard → cancel → partial claim → full claim");
}

main().catch((e) => { console.error("E2E FAILED:", e); process.exit(1); });

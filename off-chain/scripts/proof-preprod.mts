/**
 * Celengan Preprod proof: split collateral -> create goal (Lock 5 tADA,
 * target +240s) -> dashboard -> full Claim at maturity.
 * Koios keyless. Wallet key read from ../../wallet/payment.skey (never printed).
 * Run: cd off-chain && npx tsx scripts/proof-preprod.mts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { KoiosProvider, MeshTxBuilder, MeshWallet } from "@meshsdk/core";
import { Celengan, GoalStore, lovelaceToAda } from "../src/celengan.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const explorer = (h: string) => `https://preprod.cardanoscan.io/transaction/${h}`;

async function waitUtxos(provider: KoiosProvider, address: string, pred: (u: any[]) => boolean, label: string) {
  for (let i = 0; i < 40; i++) {
    const u = await provider.fetchAddressUTxOs(address);
    if (pred(u)) return u;
    log(`waiting ${label}… utxos=${u.length}`);
    await sleep(15_000);
  }
  throw new Error(`timeout waiting ${label}`);
}

async function main() {
  const provider = new KoiosProvider("preprod");
  const skey = JSON.parse(readFileSync(new URL("../../wallet/payment.skey", import.meta.url), "utf8"));
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "cli", payment: skey.cborHex },
  });
  // Funded enterprise address (no stake part); MeshWallet derives a base
  // address from the cli key, but the tADA sits at this address. Same
  // payment key hash, so signing still works.
  const address = readFileSync(new URL("../../wallet/address.txt", import.meta.url), "utf8").trim();
  log("address:", address);
  const app = new Celengan({ fetcher: provider, submitter: provider, networkId: 0, network: "preprod" });
  log("script address:", app.scriptAddress);

  let utxos = await provider.fetchAddressUTxOs(address);
  const bal = utxos.reduce((s: bigint, u: any) => s + BigInt(u.output.amount[0].quantity), 0n);
  log("balance tADA:", lovelaceToAda(bal), "utxos:", utxos.length);
  const proof: Record<string, string> = { address, scriptAddress: app.scriptAddress };

  // 1) Split a 10 tADA collateral UTxO if none exists.
  let collateral = utxos.find((u: any) => u.output.amount[0].quantity === "10000000");
  if (!collateral) {
    const builder = new MeshTxBuilder({ fetcher: provider, submitter: provider, network: "preprod" });
    const unsigned = await builder
      .txOut(address, [{ unit: "lovelace", quantity: "10000000" }])
      .changeAddress(address)
      .selectUtxosFrom(utxos)
      .complete();
    const hash = await provider.submitTx(await wallet.signTx(unsigned));
    proof.splitTx = hash;
    log("SPLIT collateral tx:", hash, explorer(hash));
    utxos = await waitUtxos(provider, address, (u) => u.some((x: any) => x.output.amount[0].quantity === "10000000"), "collateral");
    collateral = utxos.find((u: any) => u.output.amount[0].quantity === "10000000");
  }

  // 2) Create goal: 5 tADA, target +240s.
  const t0 = Date.now();
  const spend = utxos.filter((u: any) => u !== collateral);
  const g = await app.buildCreateGoalTx({
    ownerAddress: address,
    input: { name: "Preprod proof", amountAda: 5, targetTime: t0 + 240_000 },
    utxos: spend,
    now: t0,
  });
  const lockHash = await provider.submitTx(await wallet.signTx(g.unsignedTx));
  proof.lockTx = lockHash;
  log("LOCK goal tx:", lockHash, explorer(lockHash));

  const store = new GoalStore("preprod.goals");
  let goals: any[] = [];
  for (let i = 0; i < 40 && goals.length === 0; i++) {
    await sleep(15_000);
    goals = await app.listGoals(address, store);
    log("dashboard goals:", goals.length);
  }
  if (!goals.length) throw new Error("goal not visible on Preprod");
  const goal = goals[0];
  store.put({ utxoRef: goal.utxoRef, name: "Preprod proof", createdAt: t0, network: "preprod" });
  log(`goal locked=${lovelaceToAda(goal.lockedLovelace)} claimable=${lovelaceToAda(goal.claimableLovelace)} status=${goal.status}`);

  // 3) Wait maturity (+ buffer), full claim.
  const wait = t0 + 300_000 - Date.now();
  if (wait > 0) { log(`waiting ${Math.round(wait / 1000)}s for maturity…`); await sleep(wait); }
  goals = await app.listGoals(address, store);
  const matured = goals.find((x: any) => x.totalLovelace === 5_000_000n) ?? goals[0];
  log(`matured status=${matured.status} claimable=${lovelaceToAda(matured.claimableLovelace)}`);
  utxos = await provider.fetchAddressUTxOs(address);
  collateral = utxos.find((u: any) => u.output.amount[0].quantity === "10000000") ?? collateral;
  const claimTx = await app.buildClaimGoalTx({
    ownerAddress: address,
    goal: matured,
    utxos: utxos.filter((u: any) => u !== collateral),
    collateralUtxo: collateral,
  });
  const claimHash = await provider.submitTx(await wallet.signTx(claimTx));
  proof.claimTx = claimHash;
  log("FULL CLAIM tx:", claimHash, explorer(claimHash));

  await sleep(30_000);
  utxos = await provider.fetchAddressUTxOs(address);
  const finalBal = utxos.reduce((s: bigint, u: any) => s + BigInt(u.output.amount[0].quantity), 0n);
  proof.finalBalanceAda = String(lovelaceToAda(finalBal));
  log("final balance tADA:", proof.finalBalanceAda);
  writeFileSync(new URL("../../docs/preprod-proof.json", import.meta.url), JSON.stringify(proof, null, 2));
  log("PREPROD PROOF COMPLETE", JSON.stringify(proof));
}

main().catch((e) => { console.error("PREPROD PROOF FAILED:", e); process.exit(1); });

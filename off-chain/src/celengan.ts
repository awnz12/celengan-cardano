/**
 * Celengan — goal-savings vault on Cardano.
 *
 * The judged new functionality: a goal layer around the ContractsLibrary
 * linear-vesting contract. One savings goal = one vesting UTxO. The chain
 * knows amounts and dates (the library datum); only this app knows the
 * goal's name (goal store, keyed by the lock UTxO reference).
 *
 * Flows: create goal (Lock) → dashboard → claim vested slice (partial
 * Claim) → claim all at target date (full Claim) → recover a forgotten
 * goal after the grace period (Cancel). Transaction construction is
 * delegated to the library builders — never hand-rolled here.
 */

import {
  buildCancelTx,
  buildClaimTx,
  buildLockTx,
  vestedQuantity,
  vestingScriptAddress,
  type VestingDatum,
} from "@contracts-library/meshjs";
import {
  deserializeDatum,
  MeshTxBuilder,
  resolvePaymentKeyHash,
  SLOT_CONFIG_NETWORK,
  type IEvaluator,
  type IFetcher,
  type ISubmitter,
  type SlotConfig,
  type UTxO,
} from "@meshsdk/core";

export const LOVELACE_PER_ADA = 1_000_000n;
/** Minimum goal size: the UTxO must carry min-ada plus a real pot. */
export const MIN_GOAL_LOVELACE = 2_000_000n;
export const DEFAULT_GRACE_DAYS = 30;
const DAY_MS = 86_400_000;

export interface GoalInput {
  name: string;
  /** Target amount in ADA (decimal allowed, e.g. 12.5). */
  amountAda: number;
  /** Target date, POSIX ms. Must be in the future. */
  targetTime: number;
  /** Grace days after the target before Cancel unlocks. Default 30. */
  graceDays?: number;
}

export interface GoalRecord {
  /** "<lockTxHash>#<outputIndex>" — join key and goal identity. */
  utxoRef: string;
  name: string;
  createdAt: number;
  network: string;
}

export interface GoalView {
  utxoRef: string;
  name: string;
  datum: VestingDatum;
  /** Lovelace still locked in the UTxO right now. */
  lockedLovelace: bigint;
  /** Original goal total in lovelace. */
  totalLovelace: bigint;
  /** Vested (claimable) lovelace at `now`, capped by what is locked. */
  claimableLovelace: bigint;
  /** 0..100, share of the schedule elapsed in value terms. */
  progressPct: number;
  status: "saving" | "matured" | "recoverable";
  utxo: UTxO;
}

/** Validate a create-goal form. Returns human-readable problems. */
export function validateGoalInput(input: GoalInput, now: number): string[] {
  const problems: string[] = [];
  if (!input.name.trim()) problems.push("Goal name is required.");
  if (!Number.isFinite(input.amountAda) || input.amountAda <= 0)
    problems.push("Amount must be a positive number of ADA.");
  else if (adaToLovelace(input.amountAda) < MIN_GOAL_LOVELACE)
    problems.push("Amount must be at least 2 ADA (min-UTxO + a real pot).");
  if (!Number.isFinite(input.targetTime) || input.targetTime <= now)
    problems.push("Target date must be in the future.");
  const grace = input.graceDays ?? DEFAULT_GRACE_DAYS;
  if (!Number.isFinite(grace) || grace <= 0)
    problems.push("Grace period must be at least 1 day.");
  return problems;
}

export function adaToLovelace(ada: number): bigint {
  return BigInt(Math.round(ada * 1_000_000));
}

export function lovelaceToAda(lovelace: bigint): number {
  return Number(lovelace) / 1_000_000;
}

/** Build the vesting datum for a self-savings goal (beneficiary = locker). */
export function goalDatum(
  ownerAddress: string,
  input: GoalInput,
  now: number,
): VestingDatum {
  const problems = validateGoalInput(input, now);
  if (problems.length) throw new Error(problems.join(" "));
  const credential = {
    kind: "key" as const,
    hash: resolvePaymentKeyHash(ownerAddress),
  };
  const graceMs = (input.graceDays ?? DEFAULT_GRACE_DAYS) * DAY_MS;
  return {
    beneficiary: credential,
    locker: credential,
    vesting: [{ policyId: "", assetName: "", total: adaToLovelace(input.amountAda) }],
    startTime: now,
    endTime: input.targetTime,
    recoveryTime: input.targetTime + graceMs,
  };
}

/** Decode a VestingDatum from inline-datum CBOR hex (dashboard path). */
export function decodeVestingDatum(cborHex: string): VestingDatum {
  // Mesh deserializeDatum yields tagged nodes:
  //   {constructor: bigint, fields: [...]} | {bytes: hex} | {int: bigint} | {list: [...]}
  type Node = {
    constructor?: bigint;
    fields?: Node[];
    bytes?: string;
    int?: bigint;
    list?: Node[];
  };
  const d = deserializeDatum(cborHex) as Node;
  if (!d || d.constructor !== 0n || d.fields?.length !== 6)
    throw new Error("Not a VestingDatum");
  const cred = (c: Node) => ({
    kind: c.constructor === 0n ? ("key" as const) : ("script" as const),
    hash: c.fields![0].bytes!,
  });
  const assets = (d.fields[2].list ?? []).map((a) => ({
    policyId: a.fields![0].bytes!,
    assetName: a.fields![1].bytes!,
    total: a.fields![2].int!,
  }));
  return {
    beneficiary: cred(d.fields[0]),
    locker: cred(d.fields[1]),
    vesting: assets,
    startTime: Number(d.fields[3].int),
    endTime: Number(d.fields[4].int),
    recoveryTime: Number(d.fields[5].int),
  };
}

/** Pure progress/status computation for one goal UTxO at `now`. */
export function goalView(
  utxo: UTxO,
  name: string,
  now: number,
): GoalView | null {
  const cbor = utxo.output.plutusData;
  if (!cbor) return null;
  let datum: VestingDatum;
  try {
    datum = decodeVestingDatum(cbor);
  } catch {
    return null;
  }
  const adaEntry = datum.vesting.find((a) => a.policyId === "");
  if (!adaEntry) return null;
  const locked = BigInt(
    utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0",
  );
  const vested = vestedQuantity(
    adaEntry.total,
    datum.startTime,
    datum.endTime,
    now,
  );
  // Already-claimed slices left the pot; claimable is what vested minus
  // what was taken, never more than what is still locked.
  const alreadyClaimed = adaEntry.total - locked;
  const claimable =
    vested > alreadyClaimed
      ? vested - alreadyClaimed > locked
        ? locked
        : vested - alreadyClaimed
      : 0n;
  const progressPct =
    adaEntry.total === 0n
      ? 100
      : Math.min(100, Number((vested * 10000n) / adaEntry.total) / 100);
  return {
    utxoRef: `${utxo.input.txHash}#${utxo.input.outputIndex}`,
    name,
    datum,
    lockedLovelace: locked,
    totalLovelace: adaEntry.total,
    claimableLovelace: claimable,
    progressPct,
    status:
      now > datum.recoveryTime
        ? "recoverable"
        : now >= datum.endTime
          ? "matured"
          : "saving",
    utxo,
  };
}

/** App-side goal-name store. localStorage in the browser, Map in tests. */
export class GoalStore {
  private records = new Map<string, GoalRecord>();
  constructor(private storageKey = "celengan.goals.v1") {
    try {
      const raw = globalThis.localStorage?.getItem(storageKey);
      if (raw)
        for (const r of JSON.parse(raw) as GoalRecord[])
          this.records.set(r.utxoRef, r);
    } catch {
      /* storage unavailable — in-memory only */
    }
  }
  private persist() {
    try {
      globalThis.localStorage?.setItem(
        this.storageKey,
        JSON.stringify([...this.records.values()]),
      );
    } catch {
      /* ignore */
    }
  }
  put(record: GoalRecord): void {
    this.records.set(record.utxoRef, record);
    this.persist();
  }
  get(utxoRef: string): GoalRecord | undefined {
    return this.records.get(utxoRef);
  }
  list(): GoalRecord[] {
    return [...this.records.values()];
  }
  /** Name for a UTxO ref, with the honest fallback (funds never hidden). */
  nameFor(utxoRef: string): string {
    return this.records.get(utxoRef)?.name ?? "Unnamed goal";
  }
}

export interface CelenganConfig {
  fetcher: IFetcher;
  submitter: ISubmitter;
  /** 0 = testnets (preview/preprod/local), 1 = mainnet. */
  networkId?: number;
  network?: "preview" | "preprod" | "mainnet";
  /** Required only on a custom/local chain. */
  customSlotConfig?: SlotConfig;
  /**
   * Mesh network object for the tx builder/evaluator. On a local chain
   * pass `customNetwork({ magic, systemStart, slotLengthMs, epochLength })`
   * so script evaluation converts validity slots with the local clock.
   */
  meshNetwork?: NonNullable<ConstructorParameters<typeof MeshTxBuilder>[0]>["network"];
  /** Script evaluator; default is Mesh's local Scalus evaluator. On a
   * local chain pass an OgmiosProvider (local clock) instead. */
  evaluator?: IEvaluator;
}

/**
 * The Celengan app core: builds unsigned transactions for the three flows
 * and enumerates the saver's goals. Signing is the wallet's job.
 */
export class Celengan {
  readonly scriptAddress: string;
  constructor(private config: CelenganConfig) {
    this.scriptAddress = vestingScriptAddress(config.networkId ?? 0);
  }

  /**
   * Align `now` down to the enclosing slot start. The validator reads
   * the validity lower bound (a slot start) as "now", while the library
   * builder computes the continuation remainder from the `now` we pass;
   * unaligned, the remainder is up to one slot too small and the
   * validator rejects the claim.
   */
  private alignNow(now: number): number {
    // 30s safety margin: chain tip can lag wall clock a few seconds;
    // a future validity lower bound is rejected at submission.
    now -= 30_000;
    const cfg =
      this.config.customSlotConfig ??
      SLOT_CONFIG_NETWORK[this.config.network ?? "preview"];
    return cfg.zeroTime + Math.floor((now - cfg.zeroTime) / cfg.slotLength) * cfg.slotLength;
  }

  private txBuilder(): MeshTxBuilder {
    return new MeshTxBuilder({
      fetcher: this.config.fetcher,
      submitter: this.config.submitter,
      // No evaluator passed: Mesh evaluates scripts locally (Scalus)
      // using the fetcher to resolve inputs — works on Koios and local.
      network: this.config.meshNetwork ?? this.config.network ?? "preview",
      evaluator: this.config.evaluator,
      verbose: false,
    });
  }

  /** F1 — create goal: lock the pot into a fresh vesting UTxO. */
  async buildCreateGoalTx(params: {
    ownerAddress: string;
    input: GoalInput;
    utxos: UTxO[];
    now?: number;
  }): Promise<{ unsignedTx: string; datum: VestingDatum }> {
    const datum = goalDatum(params.ownerAddress, params.input, params.now ?? Date.now());
    const unsignedTx = await buildLockTx({
      txBuilder: this.txBuilder(),
      datum,
      utxos: params.utxos,
      changeAddress: params.ownerAddress,
      networkId: this.config.networkId ?? 0,
    });
    return { unsignedTx, datum };
  }

  /** F3/F4 — claim the vested slice (partial) or everything (matured). */
  async buildClaimGoalTx(params: {
    ownerAddress: string;
    goal: GoalView;
    utxos: UTxO[];
    collateralUtxo: UTxO;
    now?: number;
  }): Promise<string> {
    return buildClaimTx({
      txBuilder: this.txBuilder(),
      vestingUtxo: params.goal.utxo,
      datum: params.goal.datum,
      now: this.alignNow(params.now ?? Date.now()),
      beneficiaryAddress: params.ownerAddress,
      collateralUtxo: params.collateralUtxo,
      utxos: params.utxos,
      network: this.config.network ?? "preview",
      customSlotConfig: this.config.customSlotConfig,
    });
  }

  /** F5 — recover a forgotten goal after target + grace (Cancel). */
  async buildRecoverGoalTx(params: {
    ownerAddress: string;
    goal: GoalView;
    utxos: UTxO[];
    collateralUtxo: UTxO;
    now?: number;
  }): Promise<string> {
    const now = this.alignNow(params.now ?? Date.now());
    if (now <= params.goal.datum.recoveryTime)
      throw new Error(
        "Recovery unlocks only after the target date plus the grace period — the pot cannot be raided early, even by its owner.",
      );
    return buildCancelTx({
      txBuilder: this.txBuilder(),
      vestingUtxo: params.goal.utxo,
      datum: params.goal.datum,
      now,
      lockerAddress: params.ownerAddress,
      collateralUtxo: params.collateralUtxo,
      utxos: params.utxos,
      network: this.config.network ?? "preview",
      customSlotConfig: this.config.customSlotConfig,
    });
  }

  /** F2 — enumerate the saver's goals at the script address. */
  async listGoals(
    ownerAddress: string,
    store: GoalStore,
    now = Date.now(),
  ): Promise<GoalView[]> {
    const ownerHash = resolvePaymentKeyHash(ownerAddress);
    const utxos = await this.config.fetcher.fetchAddressUTxOs(
      this.scriptAddress,
    );
    const goals: GoalView[] = [];
    for (const utxo of utxos) {
      const ref = `${utxo.input.txHash}#${utxo.input.outputIndex}`;
      const view = goalView(utxo, store.nameFor(ref), now);
      if (view && view.datum.beneficiary.hash === ownerHash) goals.push(view);
    }
    return goals.sort((a, b) => a.datum.endTime - b.datum.endTime);
  }
}

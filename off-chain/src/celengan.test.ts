import { vestingDatumToData } from "@contracts-library/meshjs";
import { serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import {
  decodeVestingDatum,
  goalDatum,
  goalView,
  GoalStore,
  validateGoalInput,
} from "./celengan.js";

// Throwaway preview address from prep (no funds, test fixture only).
const OWNER =
  "addr_test1vp6xv6gx4tzs0r5v644g85jemtr9wdrgltge6q6lfztjfagasgfhk";
const NOW = 1_800_000_000_000;

describe("validateGoalInput", () => {
  it("accepts a sane goal", () => {
    expect(
      validateGoalInput(
        { name: "Dana darurat", amountAda: 50, targetTime: NOW + 86_400_000 },
        NOW,
      ),
    ).toEqual([]);
  });
  it("rejects past target, tiny amount, empty name, zero grace", () => {
    const problems = validateGoalInput(
      { name: " ", amountAda: 0.5, targetTime: NOW - 1, graceDays: 0 },
      NOW,
    );
    expect(problems.length).toBe(4);
  });
});

describe("goalDatum", () => {
  it("beneficiary = locker = saver; recovery = target + 30d default", () => {
    const d = goalDatum(
      OWNER,
      { name: "Laptop baru", amountAda: 12.5, targetTime: NOW + 1000 },
      NOW,
    );
    expect(d.beneficiary).toEqual(d.locker);
    expect(d.beneficiary.kind).toBe("key");
    expect(d.vesting).toEqual([
      { policyId: "", assetName: "", total: 12_500_000n },
    ]);
    expect(d.startTime).toBe(NOW);
    expect(d.endTime).toBe(NOW + 1000);
    expect(d.recoveryTime).toBe(NOW + 1000 + 30 * 86_400_000);
  });
});

describe("datum encode/decode round-trip", () => {
  it("dashboard decode recovers the locked datum exactly", () => {
    const d = goalDatum(
      OWNER,
      { name: "Liburan", amountAda: 50, targetTime: NOW + 100_000 },
      NOW,
    );
    const cbor = serializeData(vestingDatumToData(d));
    expect(decodeVestingDatum(cbor)).toEqual(d);
  });
});

function fakeUtxo(lockedLovelace: bigint): UTxO {
  const d = goalDatum(
    OWNER,
    { name: "Dana darurat", amountAda: 50, targetTime: NOW + 100_000 },
    NOW,
  );
  return {
    input: { txHash: "ab".repeat(32), outputIndex: 0 },
    output: {
      address: "addr_test1wplaceholder",
      amount: [{ unit: "lovelace", quantity: lockedLovelace.toString() }],
      plutusData: serializeData(vestingDatumToData(d)),
    },
  } as UTxO;
}

describe("goalView progress + claimable", () => {
  it("at lock: 0% and nothing claimable", () => {
    const v = goalView(fakeUtxo(50_000_000n), "Dana darurat", NOW)!;
    expect(v.progressPct).toBe(0);
    expect(v.claimableLovelace).toBe(0n);
    expect(v.status).toBe("saving");
  });
  it("midway: 50% vested, half claimable", () => {
    const v = goalView(fakeUtxo(50_000_000n), "Dana darurat", NOW + 50_000)!;
    expect(v.progressPct).toBe(50);
    expect(v.claimableLovelace).toBe(25_000_000n);
  });
  it("after a partial claim, claimable does not double-count", () => {
    // Half already claimed (25 ADA left locked); at 75% time, vested=37.5,
    // already taken 25 → claimable 12.5.
    const v = goalView(fakeUtxo(25_000_000n), "Dana darurat", NOW + 75_000)!;
    expect(v.claimableLovelace).toBe(12_500_000n);
  });
  it("at target: matured, everything left is claimable", () => {
    const v = goalView(fakeUtxo(50_000_000n), "Dana darurat", NOW + 100_000)!;
    expect(v.status).toBe("matured");
    expect(v.claimableLovelace).toBe(50_000_000n);
    expect(v.progressPct).toBe(100);
  });
  it("after target + grace: recoverable", () => {
    const v = goalView(
      fakeUtxo(50_000_000n),
      "Dana darurat",
      NOW + 100_000 + 31 * 86_400_000,
    )!;
    expect(v.status).toBe("recoverable");
  });
  it("non-vesting UTxO is ignored, not crashed on", () => {
    const junk = {
      input: { txHash: "cd".repeat(32), outputIndex: 1 },
      output: { address: "x", amount: [], plutusData: "d87980" },
    } as unknown as UTxO;
    expect(goalView(junk, "junk", NOW)).toBeNull();
  });
});

describe("GoalStore", () => {
  it("joins names by UTxO ref with honest fallback", () => {
    const store = new GoalStore("test.goals");
    store.put({
      utxoRef: "aa#0",
      name: "Dana darurat",
      createdAt: NOW,
      network: "preview",
    });
    expect(store.nameFor("aa#0")).toBe("Dana darurat");
    expect(store.nameFor("bb#1")).toBe("Unnamed goal");
    expect(store.list()).toHaveLength(1);
  });
});

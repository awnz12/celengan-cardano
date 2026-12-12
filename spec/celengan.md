# Celengan — specification

Goal-savings vault on Cardano. Full design: `../docs/DESIGN.md`.

## Actors
- **Saver** — creates goals, claims vested slices, recovers forgotten goals.
  Beneficiary and locker are the same key credential (self-savings).

## Invariants
1. One goal = one vesting UTxO at the ContractsLibrary linear-vesting
   script (hash `22de5b9b…a8bb1`, Plutus V3, used unmodified).
2. Funds release linearly from lock time to the goal's target date;
   a Claim never releases more than `vested(now)` and the remainder
   continues under the identical datum (library-enforced).
3. The locker has **no** spend path before `recovery_time`
   (= target + grace, default 30 days) — the pot cannot be raided early,
   even by its owner. Cancel after recovery is a safety valve only.
4. Goal names live off-chain (goal store keyed by UTxO ref); the datum
   carries only credentials, amount, and times. A missing name never
   hides funds ("Unnamed goal" fallback).
5. Transactions are built only with the library MeshJS builders
   (`buildLockTx` / `buildClaimTx` / `buildCancelTx`) — never hand-rolled.

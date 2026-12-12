# Celengan — Design Document

Written 8 Dec 2026 (pre-kickoff groundwork). Design level only — no entry
code exists yet; implementation happens inside the 10–14 Dec window.
Companion docs: `../PREP-STATUS.md` (prep evidence, library deep-read in
§4), `../KICKOFF-CHECKLIST.md` (10 Dec runbook).

---

## 1. Concept

Celengan turns the ContractsLibrary linear-vesting contract into a
**goal-based savings vault** for ordinary users:

> Name a goal ("Liburan ke Jepang", "Dana darurat", "Laptop baru"), pick
> a target amount and a target date, lock the ADA. The pot unlocks
> linearly as the date approaches — claim vested slices if you must, but
> the un-vested remainder is cryptographically out of reach, even from
> yourself. At the target date, claim it all.

The product story is the *celengan* (clay piggy bank): money goes in,
willpower is not part of the security model.

### Why this fits the hackathon

- Real user problem, demo-able in 2 minutes, no Cardano jargon needed.
- Composition over reinvention: the on-chain core is a formally-specified
  library contract; the judged new work is the goal layer, dashboard,
  and UX around it — exactly what prep validated as buildable in-window.
- Every property we advertise (no early full withdrawal, no goal
  merging, partial claims keep the rest locked) is a library invariant,
  not a promise.

## 2. User flows

### F1 — Create goal (Lock)
1. User connects a CIP-30 wallet (preview testnet).
2. Form: goal name (text), target amount (ADA), target date (date picker,
   must be in the future), optional grace period (default 30 days,
   advanced field).
3. App derives the vesting datum: beneficiary = locker = user's payment
   credential; vesting bundle = single entry `("", "", goal_lovelace)`;
   start = now; end = target date; recovery = end + grace.
4. `buildLockTx` (library MeshJS builder) → user signs → one vesting UTxO
   at the script address.
5. App records the goal in the **goal store** (see §4): name + UTxO ref
   (lock tx hash + output index) + created-at. Chain knows amounts and
   dates; only the app knows the name.

### F2 — Dashboard (multi-goal overview)
1. App queries the indexer for UTxOs at the vesting script address,
   filters to datums whose beneficiary == the connected wallet.
2. Each UTxO joins with its goal-store record (by UTxO ref) → goal card:
   name, target amount, target date, **progress bar** = vested % from the
   library's `vestedQuantity` mirror math, claimable-now amount.
3. UTxOs with no store record (e.g. new device) still render as
   "Unnamed goal" — funds are never hidden by a missing label.

### F3 — Claim vested slice (partial Claim)
1. On a goal card, "Claim unlocked" (disabled at 0 claimable).
2. `buildClaimTx` with `Claim` redeemer → vested slice to the user,
   remainder continues at the same address under the **same datum**.
3. Dashboard refreshes: claimed total grows, pot shrinks, schedule
   unchanged.

### F4 — Goal reached (full Claim)
Same as F3 once `now ≥ end`: the builder produces no continuation; the
goal card flips to **Completed**, the full amount lands in the wallet.

### F5 — Abandon goal (Cancel, safety valve)
Available only after `recovery_time` (= target + grace): `buildCancelTx`
with `Cancel` redeemer returns the remainder to the locker (= the user).
UI presents it honestly: "forgotten-goal recovery", buried in an
advanced menu, never as "withdraw early" — before recovery the locker
has zero power over the funds, which is the product's core guarantee.

### F6 — First-run / empty states
No wallet → connect prompt. No goals → single CTA to F1. Testnet banner
("Preview testnet — play money") always visible.

## 3. On-chain / off-chain split

| Layer | What | Whose code |
|---|---|---|
| On-chain | Linear-vesting Plutus V3 validator (pinned library build): enforces schedule, claim/cancel authorization, continuation integrity, anti-merge | ContractsLibrary `contracts-library-aiken v0.1.0` — **used as-is, not modified** |
| Off-chain tx building | Lock / Claim / Cancel transaction construction, datum CBOR, bundle validation, slot-config handling | Library MeshJS builders (`@contracts-library/meshjs`) — called, not reimplemented |
| Off-chain app (ours) | Goal store, dashboard enumeration + datum decoding, progress math presentation, create/claim/cancel UI flows, wallet session | **New code — the entry's contribution** |
| Indexer | UTxO enumeration at the script address, tx submission, chain queries | Blockfrost (preview) primary; Koios preview as read fallback (keyless, verified reachable 8 Dec) |

Rules we keep from the prep deep-read:
- Never hand-roll transactions; the lock is not validated on-chain, so
  all well-formedness rests on the library builders.
- Goal UTxO's ada = exactly the goal amount (builder handles min-UTxO);
  no extra assets in the goal UTxO.
- `start < end < recovery` enforced by the builder — never bypass it
  (a `start ≥ end` datum is permanently unspendable).

## 4. Contract surface (design level)

The surface is library-fixed (PREP-STATUS §4 has the full read); this is
the design contract Celengan builds against.

### Datum — `VestingDatum` (inline, CIP-32)
| Field | Type | Celengan value |
|---|---|---|
| `beneficiary` | `Credential` | saver's payment credential |
| `locker` | `Credential` | saver's payment credential (same — self-savings) |
| `vesting` | `[(PolicyId, AssetName, Int)]`, ascending | single entry `("", "", goal_lovelace)` |
| `start_time` | `Int` (POSIX ms) | lock moment |
| `end_time` | `Int` (POSIX ms) | goal target date |
| `recovery_time` | `Int` (POSIX ms), `> end_time` | `end_time + grace` (default 30 days) |

### Redeemers
| Redeemer | Authorized by | Effect |
|---|---|---|
| `Claim` | beneficiary signature | pays vested slice to beneficiary; remainder continues under identical datum (no continuation at/after `end_time`) |
| `Cancel` | locker signature, only with tx validity from `recovery_time + 1` ms | remainder returns to locker |

### Vesting math (on-chain, mirrored off-chain for UI)
`vested(now) = 0` if `now < start`; `= total` if `now ≥ end`; else
`floor(total · (now − start) / (end − start))`, evaluated against the
tx validity-range lower bound.

### Goal store (app-side, ours)
```
GoalRecord {
  utxoRef:      string   // "<lockTxHash>#<index>" — join key, also the goal's identity
  name:         string   // user label; chain never sees it
  createdAt:    number   // POSIX ms
  network:      "preview"
}
```
Stored in browser localStorage for the hackathon build (single-device
demo); keyed lookup by `utxoRef`. Export/import (JSON) is a stretch goal
only. Datum decode is the source of truth for amounts/dates — the store
can lose every field except the join key without endangering funds or
the dashboard (F2 fallback rendering).

### Invariants Celengan relies on (all library-proven)
1. Never release more than `vested(now)` on a Claim.
2. A Claim's continuation preserves datum and locks exactly
   `total − vested(now)`.
3. k identical vesting inputs require k continuations → goals cannot be
   merged or double-satisfied.
4. Locker has no spend path before `recovery_time`.

## 5. Test plan

### Unit (no chain)
- **Aiken** (`aiken check`): library validator tests as shipped; any
  wrapper we add gets boundary tests (claim at start, mid, end).
- **Vitest** (MeshJS side):
  - progress/`vestedQuantity` mirror: before start = 0, at start = 0,
    midpoint ≈ 50 % (floor), at end = total, after end = total.
  - datum encode/decode round-trip (`vestingDatumToData` ↔ dashboard
    decode) for a representative goal.
  - goal store: create/list/join-by-utxoRef, missing-record fallback.
  - create-goal form validation: past date rejected, zero/negative
    amount rejected, grace ≤ 0 rejected.

### Integration (preview testnet, Blockfrost)
Scripted end-to-end with **short schedules** (public testnet can't
time-travel):
1. Lock a 5 ADA goal with a 10-minute window → UTxO visible at script
   address via indexer; dashboard shows it with the right name.
2. At ~50 %: partial Claim → slice in wallet, continuation UTxO with
   same datum and reduced value.
3. After end: full Claim → no continuation; goal Completed.
4. Second goal with recovery already passed (end in past is rejected by
   the builder — so: end +1 min, grace 0-ish minimum the builder allows;
   if a near-zero grace is rejected, Cancel is covered by unit/CLI
   evidence on the hand-rolled local node instead — see Risks).
5. Record every tx hash; the demo script (§6) replays these as proof.

### Local chain (secondary)
Fresh hand-rolled cluster (the 6 Dec chain is stale — see Risks):
CLI-level lock/claim sanity if the UI path hits an indexer surprise.

### Acceptance bar for submission
F1–F4 green on preview with tx hashes captured; F5 green somewhere
(unit, local, or testnet); unit suites green; README with run
instructions; ≤ 3-minute demo video.

## 6. Demo script (for judges, ~2–3 min)

1. The celengan story (15 s, one slide or spoken over the UI).
2. Create "Dana Darurat — 50 ADA — target: 10 minutes from now" (short
   window for the demo), sign, show the lock tx on a preview explorer.
3. Dashboard: progress bar advancing; claim the vested slice live.
4. Fast-forward card: a second, pre-made goal already at maturity →
   full claim → Completed.
5. Show the code split: library validator (unmodified) vs our goal
   layer; show the test output.

## 7. Build schedule (WIB; kickoff 10 Dec 19:00, deadline 14 Dec 01:00)

| When | Block | Contents | Exit criterion |
|---|---|---|---|
| Wed 10 Dec 19:00–20:00 | Kickoff | Discord kickoff; **kakang: Blockfrost signup**; Muse scaffolds fresh project, wires `.env`, faucet tADA | first wallet funded on preview |
| Wed 10 Dec 20:00–23:00 | Lock path | F1 end-to-end with library builders; goal-store write | one real vesting UTxO on preview from our UI |
| Thu 11 Dec 10:00–13:00 | Dashboard | F2 enumeration + datum decode + progress bars | both test goals render correctly |
| Thu 11 Dec 14:00–18:00 | Claim paths | F3 partial + F4 full on short schedules | tx hashes for both claim types |
| Thu 11 Dec 19:00–22:00 | Tests I | vitest suites (progress math, store, validation) | unit green |
| Fri 12 Dec 10:00–13:00 | Cancel path | F5 (testnet if grace allows, else local-node evidence) | cancel evidence captured |
| Fri 12 Dec 14:00–18:00 | Polish | empty states, error surfaces (wallet reject, indexer lag), testnet banner, README draft | app demo-able cold |
| Fri 12 Dec 19:00–22:00 | Buffer / stretch | export/import goal store, second-goal demo prep | — |
| Sat 13 Dec 10:00–13:00 | Submission pack | README final, screenshots, demo video record | video ≤ 3 min |
| Sat 13 Dec 14:00–18:00 | Submit | submission form + repo public + final `just test` (non-devnet legs) | submitted, confirmation captured |
| Sat 13 Dec eve → Sun 14 Dec 01:00 | Reserve | fixes only; **hard stop at deadline** | — |

Submission target is Sat 13 Dec afternoon — a full evening of reserve
before the 01:00 deadline, deliberately.

## 8. Risks & fallbacks

| # | Risk | Likelihood | Fallback |
|---|---|---|---|
| R1 | Blockfrost signup stalls (email verify, dashboard friction) | Low | Koios preview is keyless and verified live 8 Dec — reads work day one; tx submission via Koios submit API or a second provider attempt. Signup stays on the checklist regardless (Blockfrost is the scaffold's native path). |
| R2 | Preview faucet needs a human step (CAPTCHA / account) | Medium | Kakang does a 2-minute tap at kickoff alongside the signup; failing that, ask in the DevX Discord for test funds. |
| R3 | Yaci local devnet still broken | **Certain** (documented NO-GO) | Not on the critical path. One 10-minute stock `yaci-devkit up` retry at kickoff, then never again. Public testnet + unit tests carry the build. |
| R4 | Hand-rolled local node stale (verified 8 Dec: chain state intact & queryable, but forging does not resume — tip is 2.7 days behind wall clock, node treats itself as syncing) | Certain | Only a secondary tool. If needed, generate a **fresh cluster** with the PREP-STATUS §7 recipe (systemStart ≈ now; ~15 min, all tuning gotchas recorded). |
| R5 | Cancel flow untestable on public testnet (builder may reject tiny grace; can't time-travel) | Medium | Cover Cancel via Aiken unit tests + hand-rolled local node (fresh cluster, accelerated epochs) and say so plainly in the README. |
| R6 | Indexer lag makes the demo flaky | Medium | Pre-create the "matured goal" for the demo (script §6 step 4) so the live segment only needs the lock + one partial claim; record the demo video from real runs, keep tx hashes as static proof. |
| R7 | Solo-builder time overrun | Medium | Cut order: stretch goals → Cancel UI polish (keep the flow, plain styling) → dashboard filters. F1–F4 + tests are never cut. |
| R8 | VM replaced mid-window (has happened twice in prep) | Low–Med | Everything lives under `~/workspace` + home-dir tool installs; scaffold is regenerable via cardano-init in minutes; this design + PREP-STATUS are the recovery map. |

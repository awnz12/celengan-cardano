# Celengan — goal-savings vault on Cardano

**Cardano DevX Hackathon entry (10–14 Dec 2026).** Solo entry by
**Wawan Gumilang (megicula)**, Indonesia. Built inside the hackathon
window with **cardano-init + ContractsLibrary** (Aiken + MeshJS).

![Celengan demo mode](app/screenshots/demo-mode.png)

## The idea

A *celengan* is the clay piggy bank Indonesian kids smash open when it's
full — you can't peek, and you can't take a little bit out early.
Celengan recreates that discipline on Cardano: create a savings goal
(name, target amount, target date), lock ADA into a Plutus V3 vesting
script, and the funds release **linearly** until your target date. You
can claim whatever slice has vested, but you can never raid the whole
pot early. At the target date the full amount is claimable. Forgot a
goal? After a grace period you can recover the remainder — a safety
valve, not an early-withdrawal door.

## Demo

`assets/demo-final.mp4` — 1:49 walkthrough with English narration and
burned-in subtitles.

## How it composes (what's library, what's new)

- **Library (unmodified):** the ContractsLibrary **linear-vesting**
  validator (`contracts-library-aiken v0.1.0`), composed as-is.
  Compiled hash `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1`
  matches the pinned library blueprint. One goal = one vesting UTxO;
  datum carries beneficiary, locker, amount, start/end/recovery times.
- **New in this entry (the judged functionality):**
  - Off-chain goal layer (`off-chain/src/celengan.ts`): goal datum
    derivation (beneficiary = locker = saver), app-side goal-name store
    keyed by lock UTxO ref (the datum has no metadata field), dashboard
    enumeration + inline-datum decode + progress/claimable math, and
    create / claim / recover flows delegating tx construction to the
    library MeshJS builders.
  - Indonesian web UI (`app/`): CIP-30 wallet connect, Koios keyless
    provider, create-goal form, goal cards with progress bars
    (saving / ready to harvest / recoverable), claim & recover actions,
    and a demo mode for judges without a wallet.

## Proof

**Tests (final run 12 Dec 2026):** `aiken build` 0 errors ·
`aiken check` **7/7** (goal-schedule boundaries) · vitest **11/11** ·
TypeScript typecheck clean.

**Local-cluster E2E** (`scripts/cluster-up.sh` +
`off-chain/scripts/e2e-local.mts`): hand-rolled cardano-node 11.0.1
cluster + Ogmios drives lock 50 ADA + lock 10 ADA → dashboard →
cancel after grace → partial claim (rest stays locked) → full claim.
Script UTxOs remaining: 0. Tx hashes in `docs/BUILD-JOURNAL.md`.

**Cardano Preprod (real testnet, 12 Dec 2026):** 5 tADA locked,
claimable grew linearly, 5 tADA claimed at maturity; final balance
99.401464 tADA (fees only).
- Lock: https://preprod.cardanoscan.io/transaction/c5874e9c7bdb34405dc2712b1c21c863121c7ae18d23230b98201b328e431626
- Claim: https://preprod.cardanoscan.io/transaction/21708790f0d167ce5cb02835ec3c9c6c5f778a5f66702864fdeba6269f96f710
- Script address: `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq`
- Raw record: `docs/preprod-proof.json`, script
  `off-chain/scripts/proof-preprod.mts` (Koios keyless).

## Run it

```bash
just build-on-chain   # Aiken build -> blueprint/plutus.json
just test-on-chain    # aiken check (7/7)
just test-off-chain   # vitest (11/11)
# Web UI: serve app/ statically, open index.html
```

Stack: cardano-init 0.5.0 · Aiken v1.1.24 · MeshJS · just · Node 24 ·
Koios keyless (Blockfrost registrations were shut down).

## Honest limits

- Testnet only (Preprod proof; UI wired to Koios Preview).
- Goal names are single-device (localStorage), keyed by UTxO ref.
- Cancel/recover proven on the local cluster — public testnet can't
  time-travel past target + 30-day grace.
- Browser-wallet flow verified at API/library/Koios level + screenshots;
  one manual run in a real browser wallet is still recommended.

## Layout

```
celengan/
├── on-chain/     Aiken — library vesting composition + goal tests
├── off-chain/    MeshJS — goal layer (src/celengan.ts) + proof scripts
├── app/          Indonesian web UI (CIP-30 + Koios) + screenshots
├── blueprint/    CIP-57 blueprint (build artifact)
├── assets/       demo-final.mp4 + demo frames
├── docs/         DESIGN.md · BUILD-JOURNAL.md · SUBMISSION-DRAFT.md
└── spec/         protocol specification
```

Team: **Wawan Gumilang (megicula)** — solo.

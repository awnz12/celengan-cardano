# Celengan — submission package DRAFT (SHOW-FIRST: nothing submitted)

Target submit: **13 Dec afternoon WIB** · Deadline: 14 Dec 01:00 WIB.
Kakang must see/approve everything below before any submission.

## One-liner
Celengan turns the ContractsLibrary linear-vesting contract into a
goal-savings vault: name a goal, lock ADA, and the pot unlocks linearly
until your target date — you can't raid your own savings early, even
from yourself.

## What was built (10 Dec night, inside the window)
- **On-chain** (`on-chain/`): library linear-vesting validator composed
  as-is via `contracts-library-aiken v0.1.0`; compiled hash matches the
  pinned library blueprint (`22de5b9b…a8bb1`). `aiken build` clean,
  `aiken check` 7/7 (goal-schedule boundary tests).
- **Off-chain core** (`off-chain/src/celengan.ts`): goal layer the
  library doesn't have — goal datum derivation (beneficiary = locker =
  saver), app-side goal-name store keyed by UTxO ref, dashboard
  enumeration + inline-datum decode + progress/claimable math, and
  create/claim/recover flows delegating tx construction to the library
  MeshJS builders. Vitest 11/11.
- **Web UI** (`app/`): Indonesian single-page app, CIP-30 wallet,
  Koios Preview keyless provider, create-goal form, goal cards with
  progress bars, claim/recover actions, honest demo mode for judges
  without a wallet. Screenshots in `app/screenshots/`.
- **Local-cluster E2E proof** (`scripts/cluster-up.sh` +
  `off-chain/scripts/e2e-local.mts`): hand-rolled cardano-node 11.0.1
  cluster (magic 42) + Ogmios evaluation; drives lock → dashboard →
  cancel-after-grace → partial claim → full claim with real tx hashes
  (see BUILD-JOURNAL.md).

- **Preprod proof (12 Dec 2026, bonus evidence)**
  (`off-chain/scripts/proof-preprod.mts`, Koios keyless): real
  lock → dashboard → maturity → full claim cycle on Cardano Preprod.
  Goal 5 tADA locked, claimable grew linearly, 5 tADA claimed at
  maturity; final wallet balance 99.401464 tADA (fees only spent).
  - Lock: https://preprod.cardanoscan.io/transaction/c5874e9c7bdb34405dc2712b1c21c863121c7ae18d23230b98201b328e431626
  - Claim: https://preprod.cardanoscan.io/transaction/21708790f0d167ce5cb02835ec3c9c6c5f778a5f66702864fdeba6269f96f710
  - Script address: `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq`
  - Raw record: `docs/preprod-proof.json`.

## Honest limits (say these in the submission)
- Testnet only (Preprod proof; UI wired to Koios Preview); goal names
  are single-device (localStorage).
- Browser wallet flow verified at API/library/Koios level + screenshots;
  needs one manual run in a real browser wallet before the demo video.
- Cancel is proven on the local cluster (public testnet can't
  time-travel past target + 30-day grace).

## Still needed before submit
1. ~~Preview faucet~~ DONE via Preprod proof above (12 Dec).
2. ~~Demo video~~ DONE assets/demo-final.mp4 1:49 EN narration+subs (12 Dec).
3. ~~Final tests~~ GREEN 12 Dec (aiken 7/7, vitest 11/11, typecheck) + form answers docs/FORM-ANSWERS.md. Repo public pending ACC.
4. Kakang approval of this package (SHOW-FIRST).

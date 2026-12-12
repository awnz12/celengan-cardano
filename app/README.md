# Celengan — web UI

Single-page app, no build step: `index.html` + `styles.css` + `app.js`.
Indonesian UI for the goal-savings vault described in `../docs/DESIGN.md`;
the app core it mirrors is `../off-chain/src/celengan.ts`.

## Run

Serve the folder statically (ES modules + import map need http, not file://):

```bash
cd app
python3 -m http.server 8000
# open http://localhost:8000
```

No wallet? Click **Lihat contoh** for a clearly-labelled demo with three
sample goals (saving / matured / recoverable). Demo data is never real.

## How it wires up

- **Wallet**: CIP-30 detection via `window.cardano.*`; connection, change
  address, UTxOs, collateral, sign + submit go through Mesh
  `BrowserWallet` (which wraps the CIP-30 API). Mainnet wallets are
  refused; the user must be on **Preview** (CIP-30 cannot distinguish
  Preview from Preprod — both are network id 0 — so the UI says so).
- **Chain reads / tx building**: `KoiosProvider('preview')` keyless
  (fetcher + submitter + evaluator via Koios' Ogmios endpoint) feeding
  `MeshTxBuilder`. Dashboard enumerates UTxOs at
  `vestingScriptAddress(0)`, decodes inline datums, filters by beneficiary
  payment-key hash — same join as `Celengan.listGoals`.
- **Transactions**: library builders only — `buildLockTx`,
  `buildClaimTx`, `buildCancelTx` from `@contracts-library/meshjs`.
  Nothing hand-rolled.
- **Goal names**: localStorage `celengan.goals.v1` keyed by
  `<txHash>#<index>` (same key/shape as `GoalStore` in the off-chain
  core), plus `celengan.pending.v1` to attach a name to a lock/claim tx
  before its output index is known. Unnamed on-chain goals still render
  ("Celengan tanpa nama") — funds are never hidden by a missing label.
- **CDN loading**: esm.sh first (import map pins a single
  `@meshsdk/core@1.9.2` instance for both packages), 12 s timeout, then
  jsDelivr `+esm` fallback (its contracts-library bundle imports the same
  jsDelivr core URL, so the pair shares one Mesh instance). If both fail,
  the page still renders and demo mode works; wallet/chain actions show
  an honest error.

## Honest limits

- Preview vs Preprod cannot be told apart via CIP-30; a Preprod wallet
  would build Preview-slot-config txs that fail on submission. The UI
  warns, it cannot enforce.
- Claim/cancel need wallet collateral set (usually 5 tADA); the app
  explains this instead of failing cryptically.
- Goal names are single-device (localStorage), per design.

# Celengan — build journal

## 10 Dec 2026 night (window opened 19:00 WIB; kickoff missed, still eligible)

### Stage 1 — contract + off-chain core ✅
- On-chain: gift-card template replaced with library linear-vesting
  wrapper (`contracts-library-aiken v0.1.0` dependency). `aiken build`
  0 errors; validator hash `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1`
  — identical to the pinned library blueprint. `aiken check` **7/7**
  (goal schedule boundaries: 0 at lock, half at midpoint, floored,
  full at/after target, monotonic).
- Off-chain: `@contracts-library/meshjs@0.1.0` installed;
  `off-chain/src/celengan.ts` goal layer (datum derivation, goal store,
  datum decode, progress/claimable, lock/claim/recover via library
  builders, slot-aligned validity bound). Vitest **11/11**, typecheck OK.

### Stage 2 — web UI ✅ (browser-wallet run still to verify manually)
- `app/` static Indonesian UI: CIP-30 connect, Koios Preview keyless,
  create-goal form, dashboard cards + progress, claim/recover, demo
  mode. Screenshots `app/screenshots/`. CDN/wallet end-to-end could not
  run inside this VM (egress); wiring verified at API level, Koios
  Preview reads verified live from Node.

### Stage 3 — local-cluster end-to-end proof ✅
Hand-rolled cluster (`scripts/cluster-up.sh`: cardano-node 11.0.1,
magic 42, Conway, protocol major 10 for Plutus V3) + Ogmios evaluation.
`off-chain/scripts/e2e-local.mts` drives the real app core:
fund → lock 2 goals → dashboard → cancel after grace → partial claim →
full claim. First complete run 13:09–13:12 UTC, exit 0:
- LOCK Dana darurat 50 ADA `145afc5cc8464e01560037d57392ccdf5db9adb73a14e87348e29268af592f1d`
- LOCK Laptop baru 10 ADA `8385b8c922eb0f55ebb9ee450e643e4b20ff90b469398d191ee023e6439a3e0d`
- CANCEL Laptop baru `5e9568a7aadc194c42a36690164f29c04cc09e67935b2925c39a1299c48e83b8`
- PARTIAL CLAIM `496c93af2654ccd0e53846333150b41bccf2c1d780669977f0d76c38a655f0b1`
- FULL CLAIM `c474186b3b69492413e3e417da2e82112cf735aa82b3487282bc6c17f18c3566`
- Script UTxOs remaining: 0; wallet 1009.97 ADA (1000 funded + 10
  collateral − fees).
Clean-timeline rerun 13:18–13:22 UTC, exit 0 (true partial claim:
19.25 ADA stayed locked, status saving, then full claim at maturity):
- LOCK `223b1ce2b9744e1493ef7530bf3d0fa5884adf8903de642fb8ad95fc4396199d`
- LOCK `bfb12682f45de5699a383ac671a05e720a437e257bc54c6cd8bd6dcbe2255c56`
- CANCEL `12b0c5a742b4c4328cc2a538b4d0e295a9b9614975e342e8e9fba9e0c814d5a6`
- PARTIAL CLAIM `953dbdcf405f82754d217613fe9eccdefd6e9e47fcd3223a50f5d376f2cb9886`
- FULL CLAIM `8504acb68536fa5a4785ea77b842808c20d21b18a44145467285a43ffa0f471d`

Bugs found & fixed by the proof (would have hit Preview too):
1. Claim validity bound must be slot-aligned — builder sizes the
   continuation from `now`, validator reads the slot start; unaligned
   remainder is a slot too small and the validator rejects.
2. Validity lower bound needs a safety margin (chain tip lags wall
   clock; future bound rejected at submission).
3. Local genesis protocol major must be ≥ 9 or Plutus V3 is unsupported.

### Stage 4 — demo + submission package (draft)
- `docs/SUBMISSION-DRAFT.md` written. Demo video not yet recorded.
- Preview proof blocked on faucet tADA (hCaptcha = kakang's tap) to
  `addr_test1vp6xv6gx4tzs0r5v644g85jemtr9wdrgltge6q6lfztjfagasgfhk`.
- SHOW-FIRST: nothing submitted anywhere.

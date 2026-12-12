# Celengan — submission form answers

Submission route (per official rules): public GitHub repo link emailed to
**contact@alwaystrue.io** before **14 Dec 2026 01:00 WIB**
(13 Dec 18:00 UTC). ACC kakang 12 Dec 2026 — submitted.

## Email subject
Cardano DevX Hackathon submission — Celengan (goal-savings vault) — Wawan Gumilang

## Email body (ready to paste after repo is public)
Hi alwaystrue team,

Here is my Cardano DevX Hackathon submission.

**Project:** Celengan — goal-savings vault on Cardano
**Repo:** https://github.com/awnz12/celengan-cardano
**Demo video (1:49):** https://youtu.be/BI4wh05hOJo
**Team:** Solo — Wawan Gumilang (megicula), Indonesia

Celengan turns the ContractsLibrary linear-vesting contract into a
goal-savings vault: name a goal, lock ADA, and the pot unlocks linearly
until your target date — you can't raid your own savings early, even
from yourself.

Built inside the hackathon window with cardano-init + ContractsLibrary:
- On-chain: library linear-vesting validator composed as-is
  (hash 22de5b9b…a8bb1, matches pinned blueprint); aiken check 7/7.
- Off-chain (new): goal layer, goal-name store, dashboard with
  progress/claimable math, create/claim/recover flows; vitest 11/11.
- Indonesian web UI (CIP-30 + Koios keyless) with judge demo mode.
- Proof: local-cluster E2E (lock → cancel-after-grace → partial claim →
  full claim) and a real Cardano Preprod cycle — 5 tADA locked and
  claimed at maturity:
  Lock https://preprod.cardanoscan.io/transaction/c5874e9c7bdb34405dc2712b1c21c863121c7ae18d23230b98201b328e431626
  Claim https://preprod.cardanoscan.io/transaction/21708790f0d167ce5cb02835ec3c9c6c5f778a5f66702864fdeba6269f96f710

Honest limits: testnet only; goal names are single-device
(localStorage); cancel proven on local cluster (public testnet can't
time-travel past target + grace).

Thanks for running this — happy to do the recorded conversation.

Wawan

## Form fields (if a form is shared instead)
- Project name: Celengan
- One-liner: Goal-savings vault on Cardano — lock ADA for a named goal,
  it unlocks linearly until your target date; you can't raid it early.
- Team members: Wawan Gumilang (megicula) — solo
- Stack: cardano-init, Aiken, MeshJS, ContractsLibrary linear vesting,
  Koios (keyless)
- What's new vs library: goal layer + store + dashboard + flows + UI
  (validator itself is the library's, unmodified)
- Demo: assets/demo-final.mp4 (1:49, English narration + subtitles)

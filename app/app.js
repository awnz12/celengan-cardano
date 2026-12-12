/**
 * Celengan — web UI (browser glue).
 *
 * The judged app core lives in ../off-chain/src/celengan.ts (Celengan class,
 * GoalStore, goalView, validateGoalInput). This file is the thin browser
 * layer around it: CIP-30 wallet session, Koios Preview reads, goal-name
 * store in localStorage, and rendering. Transaction construction is NOT
 * hand-rolled here — it calls the library builders from
 * @contracts-library/meshjs (buildLockTx / buildClaimTx / buildCancelTx),
 * exactly like the off-chain core does.
 *
 * Datum decode + goal-view math below copy the *shape* of
 * decodeVestingDatum()/goalView() in off-chain/src/celengan.ts, translated
 * to plain JS with Indonesian UI strings. Keep the two in sync.
 */

// ---------------------------------------------------------------------------
// Constants (mirror off-chain/src/celengan.ts)
// ---------------------------------------------------------------------------
const LOVELACE_PER_ADA = 1_000_000n;
const MIN_GOAL_LOVELACE = 2_000_000n;
const DEFAULT_GRACE_DAYS = 30;
const DAY_MS = 86_400_000;
const STORE_KEY = "celengan.goals.v1"; // same key as GoalStore in celengan.ts
const PENDING_KEY = "celengan.pending.v1";
const EXPLORER_TX = "https://preview.cardanoscan.io/transaction/";

// ---------------------------------------------------------------------------
// Library loading: esm.sh first, jsDelivr +esm fallback.
//
// esm.sh sometimes takes very long to build a package on first request
// (observed 10 Dec 2026: @contracts-library/meshjs answered "timeout, the
// module is not built yet" repeatedly, while @meshsdk/core was fine).
// jsDelivr's +esm bundle of the contracts library imports
// /npm/@meshsdk/core@1.9.2/+esm, so importing core from that exact URL
// keeps a single shared Mesh instance for the fallback pair.
// ---------------------------------------------------------------------------
let mesh = null; // @meshsdk/core
let lib = null; // @contracts-library/meshjs
let provider = null; // KoiosProvider('preview') — keyless
let scriptAddress = null;
let libError = null;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timeout ${ms}ms`)), ms),
    ),
  ]);
}

async function loadLibs() {
  const attempts = [
    {
      name: "esm.sh",
      core: () => import("@meshsdk/core"),
      contracts: () => import("@contracts-library/meshjs"),
      timeoutMs: 12_000,
    },
    {
      name: "jsDelivr",
      core: () =>
        import("https://cdn.jsdelivr.net/npm/@meshsdk/core@1.9.2/+esm"),
      contracts: () =>
        import("https://cdn.jsdelivr.net/npm/@contracts-library/meshjs@0.1.0/+esm"),
      timeoutMs: 30_000,
    },
  ];
  let lastErr = null;
  for (const attempt of attempts) {
    try {
      const [core, contracts] = await withTimeout(
        Promise.all([attempt.core(), attempt.contracts()]),
        attempt.timeoutMs,
        attempt.name,
      );
      mesh = core;
      lib = contracts;
      // Koios Preview, keyless: KoiosProvider('preview') sends no auth
      // header when no token is given (verified in @meshsdk/provider
      // source). It implements IFetcher + ISubmitter + IEvaluator
      // (evaluate via Koios' Ogmios endpoint), which is everything
      // MeshTxBuilder needs for the script-spending claim/cancel txs.
      provider = new mesh.KoiosProvider("preview");
      scriptAddress = lib.vestingScriptAddress(0);
      return attempt.name;
    } catch (err) {
      lastErr = err;
      console.warn(`[celengan] muat pustaka via ${attempt.name} gagal:`, err);
    }
  }
  libError = lastErr;
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Goal store (localStorage, keyed by utxoRef — same shape as GoalStore in
// celengan.ts). The chain knows amounts/dates; only this store knows names.
// ---------------------------------------------------------------------------
const goalStore = {
  records: new Map(),
  load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw)
        for (const r of JSON.parse(raw)) this.records.set(r.utxoRef, r);
    } catch {
      /* storage unavailable — in-memory only */
    }
  },
  persist() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify([...this.records.values()]));
    } catch {
      /* ignore */
    }
  },
  put(record) {
    this.records.set(record.utxoRef, record);
    this.persist();
  },
  remove(utxoRef) {
    this.records.delete(utxoRef);
    this.persist();
  },
  nameFor(utxoRef) {
    return this.records.get(utxoRef)?.name ?? "Celengan tanpa nama";
  },
};

// Pending names: after a lock/claim tx is submitted we know its hash but not
// yet the output index of the (continuation) vesting UTxO. Remember the name
// by tx hash; when the dashboard next sees a UTxO from that tx, adopt it.
const pendingNames = {
  items: [],
  load() {
    try {
      this.items = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "[]");
    } catch {
      this.items = [];
    }
  },
  persist() {
    try {
      localStorage.setItem(PENDING_KEY, JSON.stringify(this.items));
    } catch {
      /* ignore */
    }
  },
  add(txHash, name) {
    this.items = this.items.filter((p) => p.txHash !== txHash);
    this.items.push({ txHash, name, createdAt: Date.now() });
    this.persist();
  },
  /** If a UTxO ref belongs to a pending tx, adopt its name into the store. */
  reconcile(utxoRef) {
    const txHash = utxoRef.split("#")[0];
    const hit = this.items.find((p) => p.txHash === txHash);
    if (!hit) return;
    goalStore.put({
      utxoRef,
      name: hit.name,
      createdAt: hit.createdAt,
      network: "preview",
    });
    this.items = this.items.filter((p) => p.txHash !== txHash);
    this.persist();
  },
};

// ---------------------------------------------------------------------------
// Pure goal math — shape copied from off-chain/src/celengan.ts
// (validateGoalInput / decodeVestingDatum / goalView), strings localized.
// ---------------------------------------------------------------------------
function adaToLovelace(ada) {
  return BigInt(Math.round(ada * 1_000_000));
}

/** Validate a create-goal form. Returns human-readable problems (ID). */
function validateGoalInput(input, now) {
  const problems = [];
  if (!input.name.trim()) problems.push("Nama tujuan wajib diisi.");
  if (!Number.isFinite(input.amountAda) || input.amountAda <= 0)
    problems.push("Jumlah harus angka ADA yang positif.");
  else if (adaToLovelace(input.amountAda) < MIN_GOAL_LOVELACE)
    problems.push("Jumlah minimal 2 ADA (min-UTxO + isi celengan yang nyata).");
  if (!Number.isFinite(input.targetTime) || input.targetTime <= now)
    problems.push("Tanggal target harus di masa depan.");
  const grace = input.graceDays ?? DEFAULT_GRACE_DAYS;
  if (!Number.isFinite(grace) || grace < 1)
    problems.push("Masa tenggang pemulihan minimal 1 hari.");
  return problems;
}

/**
 * Local mirror of the library's vestedQuantity, used only for demo cards
 * and before the library finishes loading. Real goals always use
 * lib.vestedQuantity. Formula per DESIGN.md §4:
 *   0 if now<start; total if now>=end; else floor(total*(now-start)/(end-start))
 */
function vestedQuantityMirror(total, start, end, now) {
  if (now < start) return 0n;
  if (now >= end) return total;
  return (total * BigInt(now - start)) / BigInt(end - start);
}
function vestedQuantity(total, start, end, now) {
  return lib
    ? lib.vestedQuantity(total, start, end, now)
    : vestedQuantityMirror(total, start, end, now);
}

/** Decode a VestingDatum from inline-datum CBOR hex (dashboard path). */
function decodeVestingDatum(cborHex) {
  // Mesh deserializeDatum yields tagged nodes:
  //   {constructor: bigint, fields: [...]} | {bytes: hex} | {int: bigint} | {list: [...]}
  const d = mesh.deserializeDatum(cborHex);
  if (!d || d.constructor !== 0n || d.fields?.length !== 6)
    throw new Error("Not a VestingDatum");
  const cred = (c) => ({
    kind: c.constructor === 0n ? "key" : "script",
    hash: c.fields[0].bytes,
  });
  const assets = (d.fields[2].list ?? []).map((a) => ({
    policyId: a.fields[0].bytes,
    assetName: a.fields[1].bytes,
    total: a.fields[2].int,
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
function goalView(utxo, name, now) {
  const cbor = utxo.output.plutusData;
  if (!cbor) return null;
  let datum;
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
  const vested = vestedQuantity(adaEntry.total, datum.startTime, datum.endTime, now);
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
    demo: false,
  };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------
const fmtAda = (lovelace) => {
  const ada = Number(lovelace) / 1_000_000;
  return `${ada.toLocaleString("id-ID", { maximumFractionDigits: 6 })} ADA`;
};
const fmtDate = (ms) =>
  new Date(ms).toLocaleString("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
function fmtCountdown(ms) {
  const diff = ms - Date.now();
  if (diff <= 0) return "sudah lewat";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${Math.max(1, mins)} menit lagi`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} jam lagi`;
  return `${Math.floor(hours / 24)} hari lagi`;
}
const shortAddr = (a) => (a && a.length > 18 ? `${a.slice(0, 10)}…${a.slice(-6)}` : a ?? "");
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);

// ---------------------------------------------------------------------------
// App state + DOM
// ---------------------------------------------------------------------------
const state = {
  wallet: null, // BrowserWallet instance (CIP-30 under the hood)
  walletName: null,
  address: null, // bech32 change address
  balanceLovelace: null,
  goals: [], // GoalView[]
  dashboardState: "no-wallet", // no-wallet|loading|error|ready|demo
  dashboardError: null,
  demo: false,
  busy: false,
};

const $ = (id) => document.getElementById(id);
const els = {
  libStatus: $("libStatus"),
  walletBtn: $("walletBtn"),
  demoBtn: $("demoBtn"),
  refreshBtn: $("refreshBtn"),
  demoBanner: $("demoBanner"),
  dashboardBody: $("dashboardBody"),
  scriptAddressNote: $("scriptAddressNote"),
  createForm: $("createForm"),
  goalName: $("goalName"),
  goalAmount: $("goalAmount"),
  goalDate: $("goalDate"),
  goalGrace: $("goalGrace"),
  formErrors: $("formErrors"),
  createBtn: $("createBtn"),
  createHint: $("createHint"),
  walletModal: $("walletModal"),
  walletList: $("walletList"),
  walletEmpty: $("walletEmpty"),
  confirmModal: $("confirmModal"),
  confirmTitle: $("confirmTitle"),
  confirmBody: $("confirmBody"),
  confirmOk: $("confirmOk"),
  confirmCancel: $("confirmCancel"),
  toastRegion: $("toastRegion"),
};

function toast(message, kind = "info", txHash = null) {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  const link = txHash
    ? ` <a href="${EXPLORER_TX}${esc(txHash)}" target="_blank" rel="noopener">Lihat transaksi di explorer</a>`
    : "";
  el.innerHTML = `<span>${esc(message)}${link}</span><button class="toast-close" aria-label="Tutup">×</button>`;
  el.querySelector(".toast-close").onclick = () => el.remove();
  els.toastRegion.appendChild(el);
  setTimeout(() => el.remove(), kind === "error" ? 14_000 : 9_000);
}

// Generic confirm modal; resolves true/false.
let confirmResolve = null;
function askConfirm(title, bodyHtml, okLabel = "Ya, lanjut") {
  els.confirmTitle.textContent = title;
  els.confirmBody.innerHTML = bodyHtml;
  els.confirmOk.textContent = okLabel;
  els.confirmModal.hidden = false;
  els.confirmOk.focus();
  return new Promise((resolve) => (confirmResolve = resolve));
}
function closeConfirm(result) {
  els.confirmModal.hidden = true;
  confirmResolve?.(result);
  confirmResolve = null;
}
els.confirmOk.onclick = () => closeConfirm(true);
els.confirmCancel.onclick = () => closeConfirm(false);
document.querySelectorAll("[data-close-modal]").forEach((b) => {
  b.onclick = () => {
    els.walletModal.hidden = true;
    if (!els.confirmModal.hidden) closeConfirm(false);
  };
});
[els.walletModal, els.confirmModal].forEach((m) => {
  m.addEventListener("click", (e) => {
    if (e.target === m) {
      m.hidden = true;
      if (m === els.confirmModal) closeConfirm(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Demo goals — clearly labelled, never presented as real. Computed relative
// to now so the three states always read correctly: saving ~62%, matured,
// recoverable. Action buttons render disabled with a "Demo" label.
// ---------------------------------------------------------------------------
function demoGoals() {
  const now = Date.now();
  const mk = ({ name, totalAda, lockedAda, start, end, recovery }) => {
    const total = adaToLovelace(totalAda);
    const locked = adaToLovelace(lockedAda);
    const vested = vestedQuantityMirror(total, start, end, now);
    const alreadyClaimed = total - locked;
    const claimable =
      vested > alreadyClaimed
        ? vested - alreadyClaimed > locked
          ? locked
          : vested - alreadyClaimed
        : 0n;
    return {
      utxoRef: "contoh",
      name,
      datum: { startTime: start, endTime: end, recoveryTime: recovery },
      lockedLovelace: locked,
      totalLovelace: total,
      claimableLovelace: claimable,
      progressPct: Math.min(100, Number((vested * 10000n) / total) / 100),
      status: now > recovery ? "recoverable" : now >= end ? "matured" : "saving",
      demo: true,
    };
  };
  return [
    mk({
      name: "Liburan ke Jepang",
      totalAda: 50, lockedAda: 50,
      start: now - 62 * DAY_MS, end: now + 38 * DAY_MS,
      recovery: now + 68 * DAY_MS,
    }),
    mk({
      name: "Dana darurat",
      totalAda: 20, lockedAda: 20,
      start: now - 90 * DAY_MS, end: now - 2 * DAY_MS,
      recovery: now + 28 * DAY_MS,
    }),
    mk({
      name: "Laptop baru (terlupa)",
      totalAda: 15, lockedAda: 9,
      start: now - 120 * DAY_MS, end: now - 45 * DAY_MS,
      recovery: now - 15 * DAY_MS,
    }),
  ];
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
const STATUS_LABEL = {
  saving: "Menabung",
  matured: "Siap panen",
  recoverable: "Bisa dipulihkan",
};

function goalCardHtml(g) {
  const pct = Math.round(g.progressPct * 10) / 10;
  const pctLabel = pct.toLocaleString("id-ID", { maximumFractionDigits: 1 });
  const claimable = g.claimableLovelace;
  const claimLabel =
    g.status === "matured" || g.status === "recoverable"
      ? "Panen semua"
      : "Ambil yang sudah terbuka";
  const demoBadge = g.demo ? `<span class="badge badge-demo">Contoh</span>` : "";
  const refLine = g.demo
    ? `<div class="goal-ref">data contoh — bukan UTxO sungguhan</div>`
    : `<div class="goal-ref" title="${esc(g.utxoRef)}">UTxO ${esc(g.utxoRef.slice(0, 18))}…#${esc(g.utxoRef.split("#")[1] ?? "")}</div>`;

  let actions;
  if (g.demo) {
    actions = `
      <button class="btn btn-secondary" disabled>${claimLabel} (demo)</button>
      ${g.status === "recoverable"
        ? `<button class="btn btn-outline-clay" disabled>Pulihkan celengan (demo)</button>
           <p class="recover-note">Pemulihan celengan terlupa — bukan tarik lebih awal. Hanya terbuka setelah tanggal target + masa tenggang.</p>`
        : ""}`;
  } else {
    actions = `
      <button class="btn btn-secondary" data-action="claim" data-ref="${esc(g.utxoRef)}"
        ${claimable === 0n || state.busy ? "disabled" : ""}>
        ${claimLabel}${claimable > 0n ? ` · ${fmtAda(claimable)}` : ""}
      </button>
      ${claimable === 0n && g.status === "saving"
        ? `<span class="recover-note">Belum ada yang terbuka — bagian pertamamu matang seiring waktu berjalan.</span>`
        : ""}
      ${g.status === "recoverable"
        ? `<button class="btn btn-outline-clay" data-action="recover" data-ref="${esc(g.utxoRef)}" ${state.busy ? "disabled" : ""}>
             Pulihkan celengan terlupa
           </button>
           <p class="recover-note">Pemulihan celengan terlupa — bukan tarik lebih awal. Tombol ini hanya muncul karena tanggal target + masa tenggang sudah lewat.</p>`
        : ""}`;
  }

  return `
  <article class="goal-card status-${g.status}${g.demo ? " is-demo" : ""}">
    <div class="goal-top">
      <div>
        <h3 class="goal-name">${esc(g.name)}</h3>
        ${refLine}
      </div>
      <div>
        <span class="badge badge-${g.status}">${STATUS_LABEL[g.status]}</span>${demoBadge}
      </div>
    </div>

    <div class="progress-wrap">
      <div class="progress-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"
           aria-label="Kemajuan ${esc(g.name)}: ${pctLabel} persen terbuka">
        <div class="progress-fill" style="width:${pct}%"></div>
      </div>
      <div class="progress-labels">
        <span><strong>${pctLabel}%</strong> sudah terbuka</span>
        <span>${g.status === "saving"
          ? `target ${fmtCountdown(g.datum.endTime)}`
          : g.status === "matured"
            ? "target tercapai"
            : "lewat masa tenggang"}</span>
      </div>
    </div>

    <div class="goal-stats">
      <div class="stat">
        <div class="stat-label">Masih terkunci</div>
        <div class="stat-value">${fmtAda(g.lockedLovelace)}</div>
        <div class="stat-sub">dari target ${fmtAda(g.totalLovelace)}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Bisa diambil sekarang</div>
        <div class="stat-value">${fmtAda(claimable)}</div>
        <div class="stat-sub">${claimable === 0n ? "belum ada yang matang" : "tanpa mengganggu sisanya"}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Tanggal target</div>
        <div class="stat-value">${fmtDate(g.datum.endTime)}</div>
        <div class="stat-sub">pemulihan mulai ${fmtDate(g.datum.recoveryTime)}</div>
      </div>
    </div>

    <div class="goal-actions">${actions}</div>
  </article>`;
}

const EMPTY_PIG = `
<svg class="empty-art" viewBox="0 0 100 100" aria-hidden="true">
  <circle cx="50" cy="56" r="38" fill="#e8a184"/>
  <rect x="34" y="34" width="32" height="7" rx="3.5" fill="#3b2a20"/>
  <circle cx="50" cy="16" r="11" fill="#e9b44c" stroke="#b9552f" stroke-width="3"/>
  <circle cx="38" cy="58" r="4" fill="#3b2a20"/>
  <ellipse cx="66" cy="62" rx="10" ry="8" fill="#f3c3ab"/>
  <circle cx="63" cy="62" r="2" fill="#3b2a20"/><circle cx="69" cy="62" r="2" fill="#3b2a20"/>
</svg>`;

function renderDashboard() {
  els.demoBanner.hidden = !state.demo;
  els.refreshBtn.hidden = !(state.wallet && !state.demo);
  els.scriptAddressNote.hidden = !scriptAddress;
  if (scriptAddress) {
    els.scriptAddressNote.innerHTML =
      `Alamat kontrak vesting (Preview): <code>${esc(scriptAddress)}</code>`;
  }

  if (state.demo) {
    els.dashboardBody.innerHTML =
      `<div class="goal-list">${demoGoals().map(goalCardHtml).join("")}</div>`;
    return;
  }

  switch (state.dashboardState) {
    case "no-wallet":
      els.dashboardBody.innerHTML = `
        <div class="empty-state">
          ${EMPTY_PIG}
          <h3>Belum ada wallet terhubung</h3>
          <p>Hubungkan wallet CIP-30 di jaringan Preview untuk melihat dan membuat celengan sungguhan — atau intip dulu contohnya, tanpa wallet.</p>
          <div class="empty-actions">
            <button class="btn btn-primary" data-action="connect">Hubungkan wallet</button>
            <button class="btn btn-ghost" data-action="demo">Lihat contoh</button>
          </div>
        </div>`;
      break;
    case "loading":
      els.dashboardBody.innerHTML = `
        <div class="state-box"><div class="spinner"></div>
        <p>Membaca celenganmu dari chain lewat Koios Preview…</p></div>`;
      break;
    case "error":
      els.dashboardBody.innerHTML = `
        <div class="state-box error">
          <h3>Gagal membaca chain</h3>
          <p>${esc(state.dashboardError ?? "Terjadi kesalahan tak dikenal.")}</p>
          <p>Danamu tidak ke mana-mana — ini hanya kegagalan membaca data. Coba lagi sebentar lagi.</p>
          <button class="btn btn-primary" data-action="refresh">Coba lagi</button>
        </div>`;
      break;
    case "ready":
      if (state.goals.length === 0) {
        els.dashboardBody.innerHTML = `
          <div class="empty-state">
            ${EMPTY_PIG}
            <h3>Belum ada celengan</h3>
            <p>Wallet terhubung, tapi belum ada tujuan terkunci atas namamu. Buat yang pertama lewat formulir di sebelah — mulai dari 2 ADA testnet saja.</p>
            <div class="empty-actions">
              <button class="btn btn-primary" data-action="focus-create">Buat celengan pertama</button>
              <button class="btn btn-ghost" data-action="demo">Lihat contoh</button>
            </div>
          </div>`;
      } else {
        els.dashboardBody.innerHTML =
          `<div class="goal-list">${state.goals.map(goalCardHtml).join("")}</div>`;
      }
      break;
  }
}

function renderWalletArea() {
  const header = document.querySelector(".header-actions");
  // Rebuild: [Lihat contoh] + wallet button/chip
  header.innerHTML = "";
  const demoBtn = document.createElement("button");
  demoBtn.className = "btn btn-ghost";
  demoBtn.type = "button";
  demoBtn.textContent = state.demo ? "Keluar dari contoh" : "Lihat contoh";
  demoBtn.onclick = () => setDemo(!state.demo);
  header.appendChild(demoBtn);

  if (state.wallet && state.address) {
    const chip = document.createElement("span");
    chip.className = "wallet-chip";
    const bal =
      state.balanceLovelace != null ? ` · ${fmtAda(state.balanceLovelace)}` : "";
    chip.innerHTML = `<span>${esc(state.walletName ?? "Wallet")}${bal}</span>
      <span class="addr" title="${esc(state.address)}">${esc(shortAddr(state.address))}</span>
      <button class="disconnect" type="button">Putuskan</button>`;
    chip.querySelector(".disconnect").onclick = disconnectWallet;
    header.appendChild(chip);
    els.createHint.textContent =
      "Transaksi akan dibangun, lalu wallet-mu yang menandatangani. Periksa ringkasannya sebelum menyetujui.";
  } else {
    const btn = document.createElement("button");
    btn.className = "btn btn-primary";
    btn.type = "button";
    btn.textContent = "Hubungkan wallet";
    btn.onclick = openWalletPicker;
    header.appendChild(btn);
    els.createHint.textContent =
      "Hubungkan wallet Preview testnet dulu untuk mengunci.";
  }
}

function setBusy(busy, label) {
  state.busy = busy;
  els.createBtn.disabled = busy;
  els.createBtn.textContent = busy && label ? label : "Kunci ke celengan";
  renderDashboard();
}

// ---------------------------------------------------------------------------
// Wallet (CIP-30 via window.cardano, wrapped by Mesh BrowserWallet)
// ---------------------------------------------------------------------------
function detectedWallets() {
  const cardano = window.cardano ?? {};
  return Object.entries(cardano)
    .filter(([, w]) => w && typeof w.enable === "function" && w.apiVersion)
    .map(([key, w]) => ({
      key,
      name: w.name ?? key,
      icon: w.icon ?? null,
      version: w.apiVersion,
    }));
}

async function openWalletPicker() {
  if (!mesh) {
    toast(
      libError
        ? "Pustaka Cardano gagal dimuat dari CDN. Periksa koneksi lalu muat ulang halaman — mode contoh tetap bisa dilihat."
        : "Pustaka Cardano masih dimuat, tunggu sebentar…",
      "error",
    );
    return;
  }
  const wallets = detectedWallets();
  els.walletList.innerHTML = "";
  els.walletEmpty.hidden = wallets.length > 0;
  for (const w of wallets) {
    const btn = document.createElement("button");
    btn.className = "wallet-option";
    btn.type = "button";
    btn.innerHTML = `
      ${w.icon ? `<img src="${esc(w.icon)}" alt="" />` : ""}
      <span>${esc(w.name)}</span>
      <span class="wallet-ver">CIP-30 v${esc(w.version)}</span>`;
    btn.onclick = () => connectWallet(w);
    els.walletList.appendChild(btn);
  }
  els.walletModal.hidden = false;
}

async function connectWallet(w) {
  els.walletModal.hidden = true;
  try {
    // BrowserWallet.enable wraps window.cardano[w.key].enable() (CIP-30)
    // and converts hex addresses/UTxOs to bech32/Mesh UTxO objects.
    const wallet = await mesh.BrowserWallet.enable(w.key);
    const networkId = await wallet.getNetworkId();
    if (networkId !== 0) {
      toast(
        `Wallet ${w.name} sedang di Mainnet. Celengan ini khusus Preview testnet — ganti jaringan di wallet, lalu hubungkan lagi.`,
        "error",
      );
      return;
    }
    state.wallet = wallet;
    state.walletName = w.name;
    state.address = await wallet.getChangeAddress();
    state.demo = false;
    await refreshBalance();
    renderWalletArea();
    toast(`Wallet ${w.name} terhubung (${shortAddr(state.address)}). Pastikan jaringannya Preview, ya.`, "success");
    await refreshGoals();
  } catch (err) {
    console.error("[celengan] connect gagal:", err);
    toast(`Gagal menghubungkan wallet: ${err?.message ?? err}`, "error");
  }
}

function disconnectWallet() {
  state.wallet = null;
  state.walletName = null;
  state.address = null;
  state.balanceLovelace = null;
  state.goals = [];
  state.dashboardState = "no-wallet";
  renderWalletArea();
  renderDashboard();
}

async function refreshBalance() {
  if (!state.wallet) return;
  try {
    const utxos = await state.wallet.getUtxos();
    state.balanceLovelace = utxos.reduce(
      (sum, u) =>
        sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
      0n,
    );
  } catch {
    state.balanceLovelace = null;
  }
}

// ---------------------------------------------------------------------------
// Dashboard data: enumerate script UTxOs via Koios, filter to this wallet.
// (Same join as Celengan.listGoals in celengan.ts.)
// ---------------------------------------------------------------------------
async function refreshGoals() {
  if (!state.wallet || !provider) return;
  state.dashboardState = "loading";
  renderDashboard();
  try {
    const ownerHash = mesh.resolvePaymentKeyHash(state.address);
    const utxos = await provider.fetchAddressUTxOs(scriptAddress);
    const now = Date.now();
    const goals = [];
    for (const utxo of utxos) {
      const ref = `${utxo.input.txHash}#${utxo.input.outputIndex}`;
      pendingNames.reconcile(ref);
      const view = goalView(utxo, goalStore.nameFor(ref), now);
      if (view && view.datum.beneficiary.hash === ownerHash) goals.push(view);
    }
    goals.sort((a, b) => a.datum.endTime - b.datum.endTime);
    state.goals = goals;
    state.dashboardState = "ready";
    state.dashboardError = null;
  } catch (err) {
    console.error("[celengan] fetchAddressUTxOs gagal:", err);
    state.dashboardState = "error";
    state.dashboardError =
      `Koios Preview tidak menjawab (${err?.message ?? err}). ` +
      "Indexer bisa saja sedang lambat atau rate-limit — data chain-mu aman.";
  }
  renderDashboard();
}

/** Poll the dashboard a few times after a tx, until the change shows up. */
async function refreshGoalsUntil(predicate, tries = 6, delayMs = 7_000) {
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, delayMs));
    await refreshGoals();
    await refreshBalance();
    renderWalletArea();
    if (predicate(state.goals)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Tx flows — builders from @contracts-library/meshjs, signing by the wallet.
// Mirrors Celengan.buildCreateGoalTx / buildClaimGoalTx / buildRecoverGoalTx.
// ---------------------------------------------------------------------------
function txBuilder() {
  return new mesh.MeshTxBuilder({
    fetcher: provider,
    submitter: provider,
    evaluator: provider,
    verbose: false,
  });
}

async function signAndSubmit(unsignedTx) {
  const signedTx = await state.wallet.signTx(unsignedTx, false);
  return state.wallet.submitTx(signedTx);
}

async function walletUtxosAndCollateral() {
  const utxos = await state.wallet.getUtxos();
  let collateral = null;
  try {
    const list = await state.wallet.getCollateral();
    collateral = list?.[0] ?? null;
  } catch {
    collateral = null;
  }
  if (!collateral) {
    throw new Error(
      "Wallet belum punya collateral. Aktifkan/set collateral (biasanya 5 ADA testnet) di pengaturan wallet, lalu coba lagi — collateral hanya dipakai kalau kontrak gagal, tidak ikut terpotong pada transaksi normal.",
    );
  }
  // Never offer the collateral UTxO as a regular fee input too.
  const feeUtxos = utxos.filter(
    (u) =>
      !(
        u.input.txHash === collateral.input.txHash &&
        u.input.outputIndex === collateral.input.outputIndex
      ),
  );
  return { utxos: feeUtxos, collateralUtxo: collateral };
}

async function createGoal(input) {
  const now = Date.now();
  const problems = validateGoalInput(input, now);
  if (problems.length) throw new Error(problems.join(" "));

  const credential = {
    kind: "key",
    hash: mesh.resolvePaymentKeyHash(state.address),
  };
  const graceMs = (input.graceDays ?? DEFAULT_GRACE_DAYS) * DAY_MS;
  const datum = {
    beneficiary: credential,
    locker: credential,
    vesting: [
      { policyId: "", assetName: "", total: adaToLovelace(input.amountAda) },
    ],
    startTime: now,
    endTime: input.targetTime,
    recoveryTime: input.targetTime + graceMs,
  };

  const utxos = await state.wallet.getUtxos();
  const unsignedTx = await lib.buildLockTx({
    txBuilder: txBuilder(),
    datum,
    utxos,
    changeAddress: state.address,
    networkId: 0,
  });
  const txHash = await signAndSubmit(unsignedTx);
  pendingNames.add(txHash, input.name.trim());
  return txHash;
}

async function claimGoal(goal) {
  const { utxos, collateralUtxo } = await walletUtxosAndCollateral();
  // Validity lower bound slightly in the past so a chain tip a few seconds
  // behind wall clock doesn't reject the tx; vested amount is computed at
  // the same instant, so we never ask for more than has vested.
  // Align down to the slot start: the validator reads the validity
  // lower bound as "now" and the builder sizes the continuation from
  // this instant — unaligned, the remainder is a slot too small.
  const now = Math.floor((Date.now() - 30_000) / 1000) * 1000;
  const unsignedTx = await lib.buildClaimTx({
    txBuilder: txBuilder(),
    vestingUtxo: goal.utxo,
    datum: goal.datum,
    now,
    beneficiaryAddress: state.address,
    collateralUtxo,
    utxos,
    network: "preview",
  });
  const txHash = await signAndSubmit(unsignedTx);
  // Partial claim leaves a continuation UTxO under the same datum — keep
  // the goal's name attached to it.
  if (goal.status === "saving") pendingNames.add(txHash, goal.name);
  return txHash;
}

async function recoverGoal(goal) {
  if (Date.now() <= goal.datum.recoveryTime)
    throw new Error(
      "Pemulihan baru terbuka setelah tanggal target + masa tenggang — celengan tidak bisa dibobol lebih awal, bahkan oleh pemiliknya.",
    );
  const { utxos, collateralUtxo } = await walletUtxosAndCollateral();
  const now = Math.ceil(Math.max(Date.now() - 30_000, goal.datum.recoveryTime + 1) / 1000) * 1000; // slot-aligned, strictly after recovery
  const unsignedTx = await lib.buildCancelTx({
    txBuilder: txBuilder(),
    vestingUtxo: goal.utxo,
    datum: goal.datum,
    now,
    lockerAddress: state.address,
    collateralUtxo,
    utxos,
    network: "preview",
  });
  const txHash = await signAndSubmit(unsignedTx);
  goalStore.remove(goal.utxoRef);
  return txHash;
}

// ---------------------------------------------------------------------------
// UI events
// ---------------------------------------------------------------------------
function setDemo(on) {
  state.demo = on;
  renderWalletArea();
  renderDashboard();
  if (on) $("appSection").scrollIntoView({ behavior: "smooth", block: "start" });
}

function readForm() {
  const dateVal = els.goalDate.value;
  return {
    name: els.goalName.value,
    amountAda: Number(els.goalAmount.value),
    targetTime: dateVal ? new Date(dateVal).getTime() : NaN,
    graceDays: Number(els.goalGrace.value || DEFAULT_GRACE_DAYS),
  };
}

function showFormErrors(problems) {
  if (!problems.length) {
    els.formErrors.hidden = true;
    els.formErrors.innerHTML = "";
    return;
  }
  els.formErrors.hidden = false;
  els.formErrors.innerHTML =
    `<ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`;
}

els.createForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = readForm();
  const problems = validateGoalInput(input, Date.now());
  if (!state.wallet) {
    problems.unshift("Hubungkan wallet Preview testnet dulu.");
    showFormErrors(problems);
    openWalletPicker();
    return;
  }
  if (
    state.balanceLovelace != null &&
    Number.isFinite(input.amountAda) &&
    adaToLovelace(input.amountAda) > state.balanceLovelace
  ) {
    problems.push(
      `Saldo wallet hanya ${fmtAda(state.balanceLovelace)} — kurangi jumlahnya atau minta tADA dari faucet Preview.`,
    );
  }
  showFormErrors(problems);
  if (problems.length) return;

  const ok = await askConfirm(
    "Kunci celengan ini?",
    `<p><strong>${esc(input.name.trim())}</strong> — ${fmtAda(adaToLovelace(input.amountAda))} terkunci sampai <strong>${fmtDate(input.targetTime)}</strong>.</p>
     <p>Isinya terbuka sedikit demi sedikit. Bagian yang belum matang <strong>tidak bisa diambil lebih awal oleh siapa pun</strong>, termasuk kamu.</p>
     <p class="warn">Pemulihan celengan terlupa baru terbuka setelah ${fmtDate(input.targetTime + input.graceDays * DAY_MS)} (target + ${input.graceDays} hari masa tenggang). Ini uang mainan Preview testnet.</p>`,
    "Ya, kunci",
  );
  if (!ok) return;

  setBusy(true, "Membangun transaksi…");
  try {
    const txHash = await createGoal(input);
    toast(
      `Celengan “${input.name.trim()}” terkunci. Menunggu konfirmasi chain…`,
      "success",
      txHash,
    );
    els.goalName.value = "";
    els.goalAmount.value = "";
    const seen = await refreshGoalsUntil((goals) =>
      goals.some((g) => g.name === input.name.trim()),
    );
    if (!seen)
      toast(
        "Transaksi terkirim, tapi indexer belum menampilkannya. Tekan “Muat ulang” sebentar lagi — namanya sudah kami simpan.",
        "info",
        txHash,
      );
  } catch (err) {
    console.error("[celengan] create gagal:", err);
    toast(`Gagal membuat celengan: ${err?.message ?? err}`, "error");
  } finally {
    setBusy(false);
  }
});

// Quick chips
document.querySelectorAll("[data-amount]").forEach((chip) => {
  chip.onclick = () => {
    els.goalAmount.value = chip.dataset.amount;
    els.goalAmount.focus();
  };
});
document.querySelectorAll("[data-days],[data-minutes]").forEach((chip) => {
  chip.onclick = () => {
    const offset = chip.dataset.days
      ? Number(chip.dataset.days) * DAY_MS
      : Number(chip.dataset.minutes) * 60_000;
    setDateInput(Date.now() + offset);
  };
});
function setDateInput(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  els.goalDate.value =
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Dashboard action delegation
els.dashboardBody.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn || btn.disabled) return;
  const action = btn.dataset.action;
  if (action === "connect") return openWalletPicker();
  if (action === "demo") return setDemo(true);
  if (action === "refresh") return refreshGoals();
  if (action === "focus-create") {
    els.goalName.focus();
    els.createForm.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  const goal = state.goals.find((g) => g.utxoRef === btn.dataset.ref);
  if (!goal) return;

  if (action === "claim") {
    const full = goal.status !== "saving";
    const ok = await askConfirm(
      full ? "Panen celengan?" : "Ambil yang sudah terbuka?",
      `<p><strong>${esc(goal.name)}</strong>: ${fmtAda(goal.claimableLovelace)} akan masuk ke wallet-mu.</p>
       ${full
         ? "<p>Ini panen penuh — celengannya selesai.</p>"
         : `<p>Sisa ${fmtAda(goal.lockedLovelace - goal.claimableLovelace)} tetap terkunci dengan jadwal yang sama sampai ${fmtDate(goal.datum.endTime)}.</p>`}`,
      full ? "Ya, panen" : "Ya, ambil",
    );
    if (!ok) return;
    setBusy(true, "Memproses…");
    try {
      const txHash = await claimGoal(goal);
      toast("Pengambilan terkirim. Menunggu konfirmasi chain…", "success", txHash);
      await refreshGoalsUntil(
        (goals) => !goals.some((g) => g.utxoRef === goal.utxoRef),
      );
    } catch (err) {
      console.error("[celengan] claim gagal:", err);
      toast(`Gagal mengambil: ${err?.message ?? err}`, "error");
    } finally {
      setBusy(false);
    }
  }

  if (action === "recover") {
    const ok = await askConfirm(
      "Pulihkan celengan terlupa?",
      `<p><strong>${esc(goal.name)}</strong>: sisa ${fmtAda(goal.lockedLovelace)} kembali ke wallet-mu dan celengannya ditutup.</p>
       <p class="warn">Ini pemulihan celengan terlupa — bukan tarik lebih awal. Jalan ini hanya terbuka karena tanggal target + masa tenggang sudah lewat (${fmtDate(goal.datum.recoveryTime)}).</p>`,
      "Ya, pulihkan",
    );
    if (!ok) return;
    setBusy(true, "Memproses…");
    try {
      const txHash = await recoverGoal(goal);
      toast("Pemulihan terkirim. Menunggu konfirmasi chain…", "success", txHash);
      await refreshGoalsUntil(
        (goals) => !goals.some((g) => g.utxoRef === goal.utxoRef),
      );
    } catch (err) {
      console.error("[celengan] recover gagal:", err);
      toast(`Gagal memulihkan: ${err?.message ?? err}`, "error");
    } finally {
      setBusy(false);
    }
  }
});

els.refreshBtn.onclick = () => refreshGoals();
$("exitDemoBtn").onclick = () => setDemo(false);
$("walletEmptyDemo").onclick = () => {
  els.walletModal.hidden = true;
  setDemo(true);
};
// Header buttons are rebuilt by renderWalletArea(); wire the static ones too.
els.demoBtn.onclick = () => setDemo(true);
els.walletBtn.onclick = openWalletPicker;

// Re-render progress every 30s from cached goals (no chain read needed).
setInterval(() => {
  if (state.demo) return renderDashboard();
  if (state.dashboardState === "ready" && state.goals.length) {
    const now = Date.now();
    state.goals = state.goals
      .map((g) => goalView(g.utxo, g.name, now) ?? g)
      .filter(Boolean);
    renderDashboard();
  }
}, 30_000);

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
goalStore.load();
pendingNames.load();
setDateInput(Date.now() + 30 * DAY_MS);
renderWalletArea();
renderDashboard();

loadLibs()
  .then((via) => {
    els.libStatus.textContent =
      `Pustaka Cardano siap (via ${via}). Data dibaca dari Koios Preview, tanpa API key.`;
    els.libStatus.className = "hero-note ok";
    renderDashboard();
  })
  .catch((err) => {
    console.error("[celengan] semua CDN gagal:", err);
    els.libStatus.textContent =
      "Pustaka Cardano gagal dimuat dari CDN — wallet & data chain tidak bisa dipakai saat ini. Mode contoh tetap bisa dilihat; muat ulang halaman untuk mencoba lagi.";
    els.libStatus.className = "hero-note err";
  });

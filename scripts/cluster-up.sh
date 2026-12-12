#!/usr/bin/env bash
# Fresh hand-rolled local cluster for Celengan E2E (recipe: PREP-STATUS §7,
# proven 6 + 9 Dec). Usage: bash scripts/cluster-up.sh  (node runs in bg,
# pid in e2e-local/node.pid; stop with kill $(cat e2e-local/node.pid))
set -euo pipefail
export PATH=$HOME/.yaci-cli/cardano-node/bin:$PATH
ROOT=$(cd "$(dirname "$0")/.." && pwd)
D=$ROOT/e2e-local
rm -rf "$D"; mkdir -p "$D"
START=$(date -u -d '+45 seconds' +%Y-%m-%dT%H:%M:%SZ)
echo "$START" > "$D/system-start.txt"
cardano-cli conway genesis create-testnet-data \
  --testnet-magic 42 --genesis-keys 3 --pools 1 --stake-delegators 1 \
  --utxo-keys 2 --total-supply 2000000000000000 \
  --start-time "$START" --out-dir "$D/cluster" >/dev/null
python3 - "$D" <<'PY'
import json, sys
D = sys.argv[1]
s = json.load(open(f"{D}/cluster/shelley-genesis.json"))
s["epochLength"] = 600; s["activeSlotsCoeff"] = 0.3; s["securityParam"] = 100
# Plutus V3 needs protocol major >= 9; genesis default is 2.
s["protocolParams"]["protocolVersion"] = {"major": 10, "minor": 0}
json.dump(s, open(f"{D}/cluster/shelley-genesis.json", "w"), indent=2)
b = json.load(open(f"{D}/cluster/byron-genesis.json"))
b["protocolConsts"]["k"] = 100
json.dump(b, open(f"{D}/cluster/byron-genesis.json", "w"), indent=2)
# Node config: adapt the proven rehearsal config, repoint genesis paths.
cfg = json.load(open("/home/hatch/workspace/hackathons/cardano-devx/devnet-rehearsal/node-config.json"))
for k in list(cfg):
    if k.endswith("GenesisFile"):
        cfg[k] = f"{D}/cluster/" + cfg[k].split("/")[-1]
json.dump(cfg, open(f"{D}/node-config.json", "w"), indent=2)
json.dump({"localRoots": [], "publicRoots": [], "useLedgerAfterSlot": -1},
          open(f"{D}/topology.json", "w"))
PY
nohup cardano-node run --config "$D/node-config.json" --topology "$D/topology.json" \
  --database-path "$D/db" --socket-path "$D/node.socket" \
  --host-addr 127.0.0.1 --port 3001 \
  --shelley-kes-key "$D/cluster/pools-keys/pool1/kes.skey" \
  --shelley-vrf-key "$D/cluster/pools-keys/pool1/vrf.skey" \
  --shelley-operational-certificate "$D/cluster/pools-keys/pool1/opcert.cert" \
  > "$D/node.log" 2>&1 &
echo $! > "$D/node.pid"
export CARDANO_NODE_SOCKET_PATH=$D/node.socket
for i in $(seq 1 40); do
  sleep 3
  TIP=$(cardano-cli conway query tip --testnet-magic 42 2>/dev/null || true)
  echo "tip: $TIP" | head -c 200; echo
  if echo "$TIP" | grep -q '"block": [1-9]'; then echo "CLUSTER UP"; exit 0; fi
done
echo "cluster failed to forge"; tail -20 "$D/node.log"; exit 1

# Ogmios (script evaluation with the local clock) on :1337.
mkdir -p "$D/ogmios"
unzip -o -q "$HOME/.yaci-cli/components/ogmios/ogmios.zip" -d "$D/ogmios"
nohup "$D/ogmios/bin/ogmios" --node-socket "$D/node.socket" \
  --node-config "$D/node-config.json" --host 127.0.0.1 --port 1337 \
  > "$D/ogmios.log" 2>&1 &
echo $! > "$D/ogmios.pid"
sleep 3
curl -s --max-time 5 http://127.0.0.1:1337/health | head -c 160; echo
echo "OGMIOS UP"

#!/usr/bin/env python3
"""autopublish.py -- publish synthex-mcp-server to npm automatically, but only
after a payment test passes.

Run hourly from cron (see scripts/AUTOPUBLISH.md). One run:

  1. clone origin/main, `npm ci`
  2. decide whether a release is needed: the live OpenAPI spec produces a tool
     set that differs from the manifest inside the latest npm tarball, OR
     package.json carries a version npm does not have yet
  3. gates: regenerate manifest, re-sync the README's live numbers
     (`npm run readme:sync`), lint, typecheck, test, build, MCP handshake
  4. PAYMENT TEST (all must pass, otherwise nothing is published):
       a. through the built MCP server (no key) every tool under test must
          advertise the production wallet, USDC on Base, and the manifest price
       b. ONE real paid call on the production origin through the existing
          delegation path: x402-receive payverify34/pay_one.py --execute
          (demo wallet 1 -> production wallet, gated by bazaar_pay_gate.py,
          verified on-chain). The route paid is the cheapest new/changed one
          that has a usable body, else the stable canary.
  5. bump version, `npm publish --access public`, poll the registry
  6. push a release branch + open a PR so main catches up (never merged here)

On any failure: nothing is published, a GitHub issue is filed once per failing
manifest hash, and the exit code is non-zero. Secrets are never printed: the
npm token goes to a 0600 temp npmrc that is deleted, and every line of output
is scrubbed of the token before it is logged.

No prices are changed and no money moves except pay_one's single gated call.
"""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

PKG = "synthex-mcp-server"
REPO = os.environ.get("AUTOPUBLISH_REPO", "hermeschoosenone-debug/synthex-mcp-server")
REPO_URL = f"https://github.com/{REPO}.git"
TOKEN_FILE = Path(os.environ.get("AUTOPUBLISH_NPM_TOKEN_FILE", "")) if os.environ.get(
    "AUTOPUBLISH_NPM_TOKEN_FILE") else next(iter(sorted(Path("/root/.hermes").glob("npm_*.json"))), None)
PAY_ONE = Path(os.environ.get("AUTOPUBLISH_PAY_ONE", "/root/x402-receive/payverify34/pay_one.py"))
EXAMPLES = Path(os.environ.get("AUTOPUBLISH_EXAMPLES", "/root/x402-receive/payverify34/bazaar_examples.json"))
PYTHON = os.environ.get("AUTOPUBLISH_PYTHON", "/usr/local/lib/hermes-agent/venv/bin/python3")
ORIGIN = os.environ.get("AUTOPUBLISH_ORIGIN", "https://x402.synthexforge.com")
STATE_DIR = Path(os.environ.get("AUTOPUBLISH_STATE", "/root/.hermes/status/mcp_autopublish"))
MAX_TEST_ATOMIC = int(os.environ.get("AUTOPUBLISH_MAX_TEST_ATOMIC", "50000"))  # $0.05 per tested route
CANARY = {"route": "/v1/email/verify", "method": "POST", "body": {"email": "release-canary@example.com"}}
# The gate allows one payment per route, so the canary must be a route that has
# not been paid yet. Override with AUTOPUBLISH_CANARY='{"method":"GET","route":"/v1/perp/funding","body":{"asset":"BTC"}}'.
if os.environ.get("AUTOPUBLISH_CANARY"):
    CANARY = json.loads(os.environ["AUTOPUBLISH_CANARY"])
USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913".lower()

_secrets: list[str] = []


def scrub(text: str) -> str:
    for s in _secrets:
        if s:
            text = text.replace(s, "[REDACTED]")
    return re.sub(r"npm_[A-Za-z0-9]{20,}", "[REDACTED]", text)


def log(msg: str) -> None:
    print(f"[{datetime.now(timezone.utc):%H:%M:%SZ}] {scrub(msg)}", flush=True)


class Fail(Exception):
    def __init__(self, stage: str, detail: str):
        super().__init__(f"{stage}: {detail}")
        self.stage, self.detail = stage, detail


def run(cmd, cwd=None, env=None, stage="cmd", timeout=900, check=True):
    e = {**os.environ, **(env or {})}
    p = subprocess.run(cmd, cwd=cwd, env=e, capture_output=True, text=True, timeout=timeout)
    out = scrub((p.stdout or "") + (p.stderr or ""))
    if check and p.returncode != 0:
        raise Fail(stage, f"`{' '.join(cmd[:4])}` exit {p.returncode}\n{out[-1800:]}")
    return p.returncode, out


def sig(tool: dict) -> str:
    pr = tool.get("pricing") or {}
    core = {
        "m": tool["endpoint"]["method"], "p": tool["remotePath"],
        "amt": pr.get("amountAtomic"), "to": (pr.get("payTo") or "").lower(),
        "in": tool.get("inputSchema"), "d": tool.get("description"),
    }
    return hashlib.sha256(json.dumps(core, sort_keys=True).encode()).hexdigest()


def tools_by_key(manifest: dict) -> dict[str, dict]:
    return {f"{t['endpoint']['method']} {t['remotePath']}": t for t in manifest["tools"]}


def published_manifest(workdir: Path) -> tuple[str, dict]:
    _, out = run(["npm", "view", PKG, "version"], stage="npm-view", timeout=60)
    latest = out.strip().splitlines()[-1].strip()
    d = workdir / "published"
    d.mkdir()
    run(["npm", "pack", f"{PKG}@{latest}", "--silent"], cwd=d, stage="npm-pack", timeout=120)
    tgz = next(d.glob("*.tgz"))
    with tarfile.open(tgz) as t:
        m = t.extractfile("package/src/generated/tools.manifest.json")
        return latest, json.loads(m.read())  # type: ignore[union-attr]


GATE = Path(os.environ.get("AUTOPUBLISH_PAY_GATE", "/root/.hermes/scripts/bazaar_pay_gate.py"))


LEDGER = Path("/root/.hermes/status/bazaar_pay_ledger.jsonl")
PAYER = "0xadB8F20C00E42509589526865223BA372802a6f7".lower()   # demo wallet 1, the only gate signer
TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
PROOF_MAX_AGE_S = 2 * 3600


def _topic_addr(a: str) -> str:
    return "0x" + a[2:].lower().rjust(64, "0")


def _receipt(tx: str) -> dict:
    import urllib.request
    req = urllib.request.Request("https://mainnet.base.org", method="POST",
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "eth_getTransactionReceipt", "params": [tx]}).encode(),
        headers={"content-type": "application/json", "User-Agent": "curl/8"})
    return json.load(urllib.request.urlopen(req, timeout=20)).get("result") or {}


def recent_paid_proof(new_by: dict, payto: str, now: float | None = None, receipt=_receipt,
                      ledger: Path | None = None):
    """Payment test (b) fallback (owner decision, rizz 2026-12-27 23:47Z): when the payer gate refuses every
    route because each has had its one payment, accept a payment the gate already recorded as settled in the
    last 2 h, through the real paid route, as the paid test. It must be a route in this manifest, for exactly
    its manifest price, and confirmed on Base: receipt status 1 and exactly one USDC Transfer of that amount
    from the demo-1 payer to payTo. Never pays, never edits the gate. Returns (route, tx) or None."""
    now = time.time() if now is None else now
    by_route = {t["remotePath"]: int(t["pricing"]["amountAtomic"]) for t in new_by.values()}
    rows = []
    try:
        lines = (ledger or LEDGER).read_text().splitlines()
    except OSError:
        return None
    for ln in lines:
        try:
            r = json.loads(ln)
        except ValueError:
            continue
        if r.get("state") != "settled" or not r.get("tx") or r.get("route") not in by_route:
            continue
        if int(r.get("amount", -1)) != by_route[r["route"]]:
            continue
        try:
            ts = datetime.strptime(r["at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
        except (KeyError, ValueError):
            continue
        if 0 <= now - ts <= PROOF_MAX_AGE_S:
            rows.append((ts, r["route"], r["tx"], int(r["amount"])))
    for _, route, tx, amount in sorted(rows, reverse=True)[:10]:
        try:
            rec = receipt(tx)
        except Exception:
            continue
        hits = [l for l in rec.get("logs", [])
                if l.get("address", "").lower() == USDC_BASE and len(l.get("topics", [])) == 3
                and l["topics"][0].lower() == TRANSFER_TOPIC
                and l["topics"][1].lower() == _topic_addr(PAYER)
                and l["topics"][2].lower() == _topic_addr(payto)
                and int(l.get("data", "0x0"), 16) == amount]
        if rec.get("status") == "0x1" and len(hits) == 1:
            return route, tx
    return None


def probe_source_down(r: dict) -> bool:
    """True when an MCP probe failed only because the route's data source is down: the service answers
    503 `temporarily_unavailable` (not sold, nothing charged) and recovers by itself. That says nothing
    about the advertised payment terms, so it is skipped, not treated as a release failure."""
    if r.get("ok"):
        return False
    ex = str(r.get("excerpt", ""))
    return ('"status": 503' in ex or '"status":503' in ex or "temporarily_unavailable" in ex)


def gate_allows(route: str, amount_atomic: int) -> tuple[bool, str]:
    """Read-only payer-gate check (never pays). pay_one's dry run does not see the one-payment-per-route
    ledger rule or the CDP pilot set, so the pick walk asks the gate directly."""
    try:
        r = subprocess.run([sys.executable, str(GATE), "--check", "--route", route, "--amount", str(amount_atomic)],
                           capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as e:
        return False, f"gate check failed to run: {e}"
    out = (r.stdout + r.stderr).strip()
    return (r.returncode == 0 and "ALLOWED" in out), (out.splitlines()[-1][:160] if out else "no output")


def semver(v: str) -> tuple[int, ...]:
    return tuple(int(x) for x in v.split(".")[:3])


def synth_body(tool: dict):
    """(kind, payload) for a route, or None when no safe body can be built."""
    key = f"{tool['endpoint']['method']} {tool['remotePath']}"
    if tool["endpoint"].get("multipart"):
        return None
    if EXAMPLES.exists():
        ex = json.loads(EXAMPLES.read_text()).get(key)
        if ex and ex.get("body_type") in (None, "json") and isinstance(ex.get("input"), dict):
            return ex["input"]
    sch = tool.get("inputSchema") or {}
    props, req = sch.get("properties") or {}, sch.get("required") or []
    out = {}
    for name in req:
        p = props.get(name, {})
        if "example" in p:
            out[name] = p["example"]
        elif isinstance(p.get("examples"), list) and p["examples"]:
            out[name] = p["examples"][0]
        elif p.get("default") not in (None, "", [], {}):
            out[name] = p["default"]
        elif p.get("enum"):
            out[name] = p["enum"][0]
        elif p.get("type") == "integer" or p.get("type") == "number":
            out[name] = p.get("minimum", 1)
        elif p.get("type") == "boolean":
            out[name] = True
        elif p.get("type") == "array":
            out[name] = []
        elif p.get("type") == "object":
            out[name] = {}
        else:
            return None  # free text we cannot invent safely
    return out


def pay_args(method: str, route: str, body: dict) -> list[str]:
    a = [PYTHON, str(PAY_ONE), "--route", route, "--method", method, "--base", ORIGIN]
    if body:
        a += ["--query" if method == "GET" else "--body", json.dumps(body)]
    return a


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true",
                    help="run every gate and the unpaid MCP check and the pay_one DRY run; never pay or publish")
    ap.add_argument("--force", action="store_true", help="release even if nothing changed")
    ap.add_argument("--no-issue", action="store_true", help="do not file a GitHub issue on failure")
    ap.add_argument("--keep", action="store_true", help="keep the work dir")
    args = ap.parse_args()

    STATE_DIR.mkdir(parents=True, exist_ok=True)
    lockf = open(STATE_DIR / "lock", "w")
    try:
        fcntl.flock(lockf, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log("another run holds the lock; exiting")
        return 0

    if TOKEN_FILE is None or not Path(TOKEN_FILE).exists():
        log("no npm token file found; cannot publish")
        return 2
    token = json.loads(Path(TOKEN_FILE).read_text()).get("token", "")
    _secrets.append(token)
    state_f = STATE_DIR / "state.json"
    state = json.loads(state_f.read_text()) if state_f.exists() else {}

    work = Path(tempfile.mkdtemp(prefix="autopublish."))
    stage = "init"
    mhash = "unknown"
    try:
        stage = "clone"
        repo = work / "repo"
        run(["git", "clone", "-q", "--depth", "20", REPO_URL, str(repo)], stage=stage, timeout=180)
        pkg = json.loads((repo / "package.json").read_text())
        stage = "install"
        run(["npm", "ci", "--no-audit", "--no-fund"], cwd=repo, stage=stage, timeout=900)

        stage = "published-manifest"
        latest, old = published_manifest(work)
        old_by = tools_by_key(old)

        stage = "regenerate"
        run(["npm", "run", "generate"], cwd=repo, stage=stage, timeout=180)
        new = json.loads((repo / "src/generated/tools.manifest.json").read_text())
        new_by = tools_by_key(new)
        added = sorted(set(new_by) - set(old_by))
        removed = sorted(set(old_by) - set(new_by))
        changed = sorted(k for k in set(new_by) & set(old_by) if sig(new_by[k]) != sig(old_by[k]))
        unpublished_version = semver(pkg["version"]) > semver(latest)
        mhash = hashlib.sha256("".join(sorted(sig(t) for t in new["tools"])).encode()).hexdigest()[:16]
        log(f"npm latest={latest} repo={pkg['version']} tools {len(old_by)}->{len(new_by)} "
            f"added={len(added)} removed={len(removed)} changed={len(changed)} hash={mhash}")
        if not (added or removed or changed or unpublished_version or args.force):
            log("up to date; nothing to release")
            return 0

        # `npm test` gates README.md against the live service and the manifest
        # just regenerated (tool counts, snapshot lag), so bring it in line first.
        stage = "readme-sync"
        run(["npm", "run", "readme:sync"], cwd=repo, stage=stage, timeout=180)
        log("readme:sync: ok")

        stage = "gates"
        for name, cmd in (("lint", ["npm", "run", "lint"]), ("typecheck", ["npm", "run", "typecheck"]),
                          ("test", ["npm", "test"]), ("build", ["npm", "run", "build"])):
            run(cmd, cwd=repo, stage=name, timeout=900)
            log(f"gate {name}: ok")
        _, hs = run(["node", "scripts/handshake.mjs"], cwd=repo, stage="handshake", timeout=120)
        m = re.search(r"tool_count=(\d+)", hs)
        if not m or int(m.group(1)) != len(new_by) + 1:
            raise Fail("handshake", f"tool_count {m.group(1) if m else '?'} != manifest {len(new_by)} + 1 free\n{hs[-500:]}")
        log(f"gate handshake: ok ({m.group(1)} tools)")

        # ---------- payment test ----------
        stage = "payment-test-mcp"
        old_payto = {(t.get("pricing") or {}).get("payTo", "").lower() for t in old["tools"]}
        new_payto = {(t.get("pricing") or {}).get("payTo", "").lower() for t in new["tools"]}
        if len(new_payto) != 1 or (len(old_payto) == 1 and new_payto != old_payto):
            raise Fail(stage, f"payTo set changed or is not unique: published={sorted(old_payto)} new={sorted(new_payto)}. "
                              "A wallet change is a human decision; nothing published.")
        payto = next(iter(new_payto))

        candidates = [k for k in added + changed if k in new_by
                      and int(new_by[k]["pricing"]["amountAtomic"]) <= MAX_TEST_ATOMIC and synth_body(new_by[k]) is not None]
        candidates.sort(key=lambda k: int(new_by[k]["pricing"]["amountAtomic"]))
        if candidates and not os.environ.get("AUTOPUBLISH_CANARY"):  # an explicit canary wins over auto-picked routes
            key = candidates[0]
            t = new_by[key]
            method, route, body = t["endpoint"]["method"], t["remotePath"], synth_body(t)
            probe_tools = [t["name"]]
        else:
            key = f"{CANARY['method']} {CANARY['route']}"
            if key not in new_by:
                raise Fail(stage, f"canary route {key} is not in the live manifest")
            t = new_by[key]
            method, route, body = CANARY["method"], CANARY["route"], CANARY["body"]
            probe_tools = [t["name"]]
            log("no new/changed route with a safe body under the spend cap; using the canary route")
        # every added tool is also probed unpaid through the MCP (free)
        probe_tools = sorted(set(probe_tools + [new_by[k]["name"] for k in added[:25]]))
        _, pout = run(["node", "scripts/mcp-probe.mjs", *probe_tools], cwd=repo,
                      env={f"PROBE_ARGS_{t['name']}": json.dumps(body)}, stage=stage, timeout=240, check=False)
        probed_ok = 0
        for line in pout.splitlines():
            if not line.startswith("{"):
                continue
            r = json.loads(line)
            tool = next((x for x in new["tools"] if x["name"] == r.get("tool")), None)
            if tool is not None and probe_source_down(r):
                log(f"MCP probe skipped {r.get('tool')}: source is down (503, not charged); payTo not checked for it")
                continue
            if not r.get("ok") or tool is None:
                raise Fail(stage, f"MCP probe failed: {line[:400]}")
            pr = r["payment_required"]
            want = int(tool["pricing"]["amountAtomic"])
            if str(pr.get("pay_to", "")).lower() != payto or str(pr.get("asset", "")).lower() != USDC_BASE \
                    or int(pr.get("amount_atomic", -1)) != want:
                raise Fail(stage, f"{r['tool']}: advertised {pr} != manifest payTo={payto} amount={want}")
            probed_ok += 1
        if probed_ok == 0:
            raise Fail(stage, "no tool could be probed through the MCP (all skipped or none ran)")
        log(f"payment test (a) through MCP ok: {probed_ok} of {len(probe_tools)} tool(s) advertise payTo={payto}")

        stage = "payment-test-paid"
        paid_key = f"{mhash}:{method} {route}"
        if state.get("paid_ok") == paid_key and time.time() - state.get("paid_at", 0) < 86400:
            log(f"payment test (b) already passed for {paid_key} within 24h; not paying again")
        else:
            # The payer gate allows one paid call per route, so the first pick may be spent
            # already. The dry run is free: walk the remaining affordable routes (new/changed
            # first, then the canary) and pay the first one the gate accepts.
            picks = [(method, route, body)]
            for k in candidates:
                tk = new_by[k]
                picks.append((tk["endpoint"]["method"], tk["remotePath"], synth_body(tk)))
            picks.append((CANARY["method"], CANARY["route"], CANARY["body"]))
            refused, seen = [], set()
            proof_used = False
            # Prefer a recent verified payment over spending a new one (owner decision 2026-12-27 23:47Z).
            proof = recent_paid_proof(new_by, payto)
            if proof is not None:
                proof_used = True
                proof_route, proof_tx = proof
                log(f"payment test (b) satisfied by a gate-recorded payment from the last 2h, verified on Base "
                    f"(status 1, one USDC Transfer of the exact amount, demo1 -> payTo): {proof_route} tx={proof_tx}")
                state.update(paid_ok=paid_key, paid_at=time.time())
                state_f.write_text(json.dumps(state))
                picks = []
            for m_, r_, b_ in picks:
                if (m_, r_) in seen:
                    continue
                seen.add((m_, r_))
                tool_ = new_by.get(f"{m_} {r_}")
                if tool_ is None:
                    refused.append(f"{m_} {r_}: not in the live manifest")
                    continue
                ok_, why_ = gate_allows(r_, int(tool_["pricing"]["amountAtomic"]))
                if not ok_:
                    refused.append(f"{m_} {r_}: gate: {why_}")
                    continue
                rc, dry = run(pay_args(m_, r_, b_), stage=stage, timeout=180, check=False)
                if rc == 0 and "DRY RUN OK" in dry:
                    method, route, body = m_, r_, b_
                    break
                refused.append(f"{m_} {r_}: {dry.strip().splitlines()[-1][:160] if dry.strip() else 'no output'}")
            else:
                if not proof_used:
                    raise Fail(stage, "pay_one dry run refused every affordable route (the gate allows one paid call "
                                      "per route; an owner exception is needed), and no gate-recorded payment from the "
                                      "last 2h verifies on Base:\n" + "\n".join(refused[:8]))
            if proof_used:
                if args.dry_run:
                    log("DRY RUN: payment test (b) satisfied by a verified recent payment; stopping before publish")
                    return 0
            elif args.dry_run:
                log(f"DRY RUN: would pay {method} {route} (pay_one dry run ok); stopping before payment")
                return 0
            else:
                rc, paid = run(pay_args(method, route, body) + ["--execute"], stage=stage, timeout=420, check=False)
                if rc != 0 or "NOT VERIFIED" in paid or "VERIFIED" not in paid:
                    raise Fail(stage, f"paid call on {method} {route} did not verify (exit {rc})\n{paid[-1500:]}")
                state.update(paid_ok=paid_key, paid_at=time.time())
                state_f.write_text(json.dumps(state))
                log(f"payment test (b) paid + verified on-chain: {method} {route}")
        if args.dry_run:
            log("DRY RUN complete; no publish")
            return 0

        # ---------- version + publish ----------
        stage = "version"
        if unpublished_version:
            version = pkg["version"]
        else:
            maj, mi, pa = semver(latest)
            version = f"{maj}.{mi + 1}.0" if (added or removed) else f"{maj}.{mi}.{pa + 1}"
        run(["npm", "version", version, "--no-git-tag-version", "--allow-same-version"], cwd=repo, stage=stage)
        run(["npm", "run", "build"], cwd=repo, stage=stage, timeout=300)

        stage = "publish"
        rc_dir = Path(tempfile.mkdtemp(prefix="npmrc."))
        rc = rc_dir / "npmrc"
        try:
            rc.write_text(f"registry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken={token}\n")
            rc.chmod(0o600)
            run(["npm", "publish", "--access", "public", "--userconfig", str(rc)], cwd=repo, stage=stage, timeout=900)
        finally:
            shutil.rmtree(rc_dir, ignore_errors=True)
        stage = "verify-registry"
        for _ in range(40):
            _, v = run(["npm", "view", PKG, "version"], stage=stage, timeout=60, check=False)
            if v.strip().endswith(version):
                break
            time.sleep(15)
        else:
            raise Fail(stage, f"{PKG}@{version} did not appear on the registry within 10 min")
        log(f"PUBLISHED {PKG}@{version} (added={len(added)} removed={len(removed)} changed={len(changed)})")

        stage = "release-pr"
        try:
            branch = f"release/{version}"
            run(["git", "checkout", "-q", "-b", branch], cwd=repo)
            run(["git", "add", "package.json", "package-lock.json", "src/generated", "README.md"], cwd=repo)
            run(["git", "-c", "user.name=hermeschoosenone-debug", "-c", "user.email=hermeschoosenone-debug@users.noreply.github.com",
                 "commit", "-q", "-m", f"release {version}: manifest, README numbers + version as published to npm"], cwd=repo)
            run(["git", "push", "-q", "origin", branch], cwd=repo, timeout=120)
            body_md = (f"<!-- claude-projects-attribution: {json.dumps({'github_login': 'hermeschoosenone-debug'})} -->\n"
                       "_Requested by **rizz** · [project thread](https://claude.ai/code/project/chan_01P7NZrhdWxG84HgB1wh5z4n?thread=cmsg_01P7NZrhdWxG84HgB1wh5z4n3qn7cihwyYx1AUvpKxLKpV)_\n\n"
                       f"Auto-published `{PKG}@{version}` after the payment test passed "
                       f"(paid `{method} {route}`). added={len(added)} removed={len(removed)} changed={len(changed)}.\n"
                       "This PR only brings `main` in line with what is already on npm.\n")
            run(["gh", "pr", "create", "--repo", REPO, "--head", branch, "--base", "main",
                 "--title", f"release {version}", "--body", body_md], cwd=repo, timeout=120)
        except Fail as e:
            log(f"release PR step failed (package IS published): {e.detail[:300]}")
        state.pop("failed_hash", None)
        state_f.write_text(json.dumps(state))
        return 0
    except Fail as e:
        log(f"FAILED at {e.stage}: {e.detail[:1500]}")
        if not args.no_issue and not args.dry_run and state.get("failed_hash") != f"{mhash}:{e.stage}":
            title = f"npm auto-publish blocked at {e.stage}"
            # At most one open issue per title: a changed manifest hash must not open a second one.
            _, existing = run(["gh", "issue", "list", "--repo", REPO, "--state", "open", "--search", f'"{title}" in:title',
                               "--json", "title", "--jq", ".[].title"], stage="issue-dedupe", check=False, timeout=60)
            if title in existing.splitlines():
                log("issue: an open issue with this title already exists; not filing another")
                state["failed_hash"] = f"{mhash}:{e.stage}"
                state_f.write_text(json.dumps(state))
                return 1
            body = (f"The auto-publish run did NOT publish `{PKG}`.\n\nStage: `{e.stage}`\nManifest hash: `{mhash}`\n\n"
                    f"```\n{scrub(e.detail)[:3000]}\n```\n\nNothing was published. It retries hourly; this issue is filed once per stage+hash.\n"
                    "If the payment stage needs a new money move, label `ask:zeus`.\n")
            rc, out = run(["gh", "issue", "create", "--repo", REPO, "--title", title, "--body", body],
                          stage="issue", check=False, timeout=120)
            log(f"issue: {out.strip()[-200:]}")
            state["failed_hash"] = f"{mhash}:{e.stage}"
            state_f.write_text(json.dumps(state))
        return 1
    finally:
        if not args.keep:
            shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())

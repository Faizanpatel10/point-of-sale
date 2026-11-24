#!/usr/bin/env python3
"""
Automated end-to-end setup and verification script for Spaza POS.

Uses Python 3 standard library only (zero external dependencies, works offline).

Examples:
  # Run a full isolated E2E setup + verification against a temp folder:
  python3 scripts/e2e_setup.py --verify

  # Set up a specific folder and keep the till running:
  python3 scripts/e2e_setup.py --dir ./scratch/my-shop --port 3001 --shop-name "Corner Shop" --owner "Faizan" --pin 4826 --passphrase "fresh bread at dawn 2026" --serve
"""

from __future__ import annotations

import argparse
import datetime
import http.cookiejar
import json
import os
import re
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SYMLINK_ITEMS = [
    "locales",
    "migrations",
    "node_modules",
    "package.json",
    "public",
    "scripts",
    "src",
    "views",
]


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class PosClient:
    """Minimal stdlib HTTP client with cookie jar and explicit redirect inspection."""

    def __init__(self, base_url: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.cookies = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.cookies),
            NoRedirectHandler(),
        )

    def request(
        self,
        method: str,
        path: str,
        data: dict[str, str] | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], str]:
        url = f"{self.base_url}{path}"
        body = None
        req_headers = dict(headers or {})
        if data is not None:
            body = urllib.parse.urlencode(data).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
        req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
        try:
            with self.opener.open(req, timeout=15) as resp:
                return resp.status, dict(resp.headers.items()), resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as err:
            return err.code, dict(err.headers.items()), err.read().decode("utf-8", errors="replace")

    def get(self, path: str, headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], str]:
        return self.request("GET", path, None, headers)

    def post(
        self,
        path: str,
        data: dict[str, str],
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], str]:
        return self.request("POST", path, data, headers)


def pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def require_cmd(name: str) -> str:
    found = shutil.which(name)
    if not found:
        raise RuntimeError(f"Required command '{name}' not found on PATH.")
    return found


def ensure_node_modules() -> None:
    if (REPO_ROOT / "node_modules").exists():
        return
    npm = require_cmd("npm")
    print("Installing Node.js dependencies (npm install)...")
    subprocess.run([npm, "install"], cwd=str(REPO_ROOT), check=True)


def prepare_workdir(target_dir: Path, port: int, fresh: bool) -> None:
    target_dir.mkdir(parents=True, exist_ok=True)
    if target_dir.resolve() != REPO_ROOT.resolve():
        for name in SYMLINK_ITEMS:
            src = REPO_ROOT / name
            dst = target_dir / name
            if not src.exists():
                continue
            if dst.is_symlink() or dst.exists():
                continue
            dst.symlink_to(src)

    if fresh:
        for sub in ("data", "backups"):
            p = target_dir / sub
            if p.exists():
                shutil.rmtree(p)

    (target_dir / "data").mkdir(exist_ok=True)
    (target_dir / "backups").mkdir(exist_ok=True)

    env_file = target_dir / ".env"
    if fresh or not env_file.exists():
        env_file.write_text(
            f"PORT={port}\nDB_PATH=./data/pos.db\nBACKUP_PASSPHRASE=\n",
            encoding="utf-8",
        )
        os.chmod(env_file, 0o600)


def start_server(target_dir: Path, port: int) -> subprocess.Popen[str]:
    node = require_cmd("node")
    env = os.environ.copy()
    for key in ("PORT", "DB_PATH", "BACKUP_PASSPHRASE", "OPEN_BROWSER"):
        env.pop(key, None)
    proc = subprocess.Popen(
        [node, "src/server.js"],
        cwd=str(target_dir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )

    health_url = f"http://127.0.0.1:{port}/health"
    deadline = time.monotonic() + 20.0
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            out = proc.stdout.read() if proc.stdout else ""
            raise RuntimeError(f"Server exited early (code {proc.returncode}):\n{out}")
        try:
            with urllib.request.urlopen(health_url, timeout=2) as resp:
                if resp.status == 200 and json.loads(resp.read().decode("utf-8")).get("ok"):
                    return proc
        except Exception:
            time.sleep(0.15)
    proc.terminate()
    raise RuntimeError(f"Timed out waiting for server at {health_url}")


def stop_server(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def assert_cond(cond: bool, message: str) -> None:
    if not cond:
        raise AssertionError(message)


def run_first_time_setup(
    client: PosClient,
    target_dir: Path,
    shop_name: str,
    owner: str,
    pin: str,
    passphrase: str,
    language: str,
) -> None:
    status, headers, body = client.get("/setup")
    if status == 302 and headers.get("Location") == "/login":
        print("[SKIP] Till is already set up (redirected to /login)")
        return

    assert_cond(status == 200, f"Expected 200 on GET /setup, got {status}")
    assert_cond('name="language"' in body, "Setup screen missing language selector")

    status, headers, body = client.post(
        "/setup",
        {
            "shop_name": shop_name,
            "name": owner,
            "pin": pin,
            "pin_again": pin,
            "language": language,
            "passphrase": passphrase,
            "passphrase_again": passphrase,
        },
    )
    assert_cond(status == 302 and headers.get("Location") == "/login", f"POST /setup failed: {status} {body[:200]}")

    # Setup must now be permanently closed
    status, headers, _ = client.get("/setup")
    assert_cond(status == 302 and headers.get("Location") == "/login", "GET /setup stayed open after owner creation")

    enc_files = list((target_dir / "backups").glob("*.db.enc"))
    assert_cond(len(enc_files) >= 1, "Expected an encrypted .db.enc backup after setup")
    print("[PASS] First-time setup")


def run_full_verification(
    client: PosClient,
    target_dir: Path,
    shop_name: str,
    owner: str,
    pin: str,
    language: str,
) -> None:
    db_path = target_dir / "data" / "pos.db"

    # 1. Sign in
    status, headers, body = client.post("/login", {"name": owner, "pin": pin})
    assert_cond(status == 302 and headers.get("Location") == "/till", f"Login failed: {status}")

    # 2. Settings + Categories + Products + Pack link
    status, headers, _ = client.post(
        "/settings",
        {
            "shop_name": shop_name,
            "shop_address": "12 Main Road, Soweto",
            "receipt_paper_mm": "80",
            "adjustment_threshold": "20.00",
        },
    )
    assert_cond(status == 302, f"POST /settings failed: {status}")

    status, _, _ = client.post("/settings/categories", {"name": "Groceries", "default_markup_pct": "25"})
    assert_cond(status == 302, f"POST /settings/categories failed: {status}")

    with sqlite3.connect(db_path) as conn:
        cat_id = conn.execute("SELECT id FROM categories WHERE name = 'Groceries'").fetchone()[0]

    for fields in [
        {
            "name": "Brown Bread 700g",
            "name_gu": "બ્રેડ 700g",
            "name_hi": "ब्रेड 700g",
            "price": "17.50",
            "cost": "12.00",
            "barcode": "6001111111111",
            "sell_by": "EACH",
            "category_id": str(cat_id),
        },
        {
            "name": "Cigarettes Pack 20",
            "price": "45.00",
            "cost": "36.00",
            "barcode": "6002222222222",
            "sell_by": "EACH",
            "category_id": str(cat_id),
        },
        {
            "name": "Tomatoes",
            "price": "35.00",
            "cost": "22.00",
            "sell_by": "WEIGHT",
            "category_id": str(cat_id),
        },
    ]:
        status, _, body = client.post("/products", fields)
        assert_cond(status == 302, f"POST /products failed for {fields['name']}: {status} {body[:200]}")

    with sqlite3.connect(db_path) as conn:
        bread_id = conn.execute("SELECT id FROM products WHERE name = 'Brown Bread 700g'").fetchone()[0]
        pack_id = conn.execute("SELECT id FROM products WHERE name = 'Cigarettes Pack 20'").fetchone()[0]

    status, _, body = client.post(
        "/products",
        {
            "name": "Single Cigarette",
            "price": "3.00",
            "sell_by": "EACH",
            "parent_product_id": str(pack_id),
            "units_per_parent": "20",
        },
    )
    assert_cond(status == 302, f"POST /products child failed: {status} {body[:200]}")

    with sqlite3.connect(db_path) as conn:
        single_id = conn.execute("SELECT id FROM products WHERE name = 'Single Cigarette'").fetchone()[0]
    print("[PASS] Categories, products & pack link")

    # 3. Supplier purchase invoice (Phase 4)
    status, headers, body = client.post(
        "/purchases",
        {
            "supplier_name": "Metro Cash & Carry",
            "invoice_number": "INV-E2E-001",
            "date": datetime.date.today().isoformat(),
            "product_id_0": str(bread_id),
            "qty_packs_0": "2",
            "pack_size_0": "10",
            "cost_per_pack_0": "120.00",
            "product_id_1": str(pack_id),
            "qty_packs_1": "2",
            "pack_size_1": "1",
            "cost_per_pack_1": "36.00",
        },
    )
    assert_cond(status == 302 and headers.get("Location", "").startswith("/purchases/"), f"Purchase failed: {status} {body[:200]}")

    with sqlite3.connect(db_path) as conn:
        bread_stock = conn.execute("SELECT COALESCE(SUM(qty_change), 0) FROM stock_movements WHERE product_id = ?", (bread_id,)).fetchone()[0]
        pack_stock = conn.execute("SELECT COALESCE(SUM(qty_change), 0) FROM stock_movements WHERE product_id = ?", (pack_id,)).fetchone()[0]
    assert_cond(bread_stock == 20 and pack_stock == 2, f"Unexpected stock after purchase: bread={bread_stock}, pack={pack_stock}")
    print("[PASS] Supplier purchase invoice & stock")

    # 4. Break-pack stock action
    status, _, body = client.post(f"/stock/{single_id}", {"kind": "break_pack", "qty": "1"})
    assert_cond(status == 302, f"Break pack failed: {status} {body[:200]}")
    with sqlite3.connect(db_path) as conn:
        pack_stock = conn.execute("SELECT COALESCE(SUM(qty_change), 0) FROM stock_movements WHERE product_id = ?", (pack_id,)).fetchone()[0]
        single_stock = conn.execute("SELECT COALESCE(SUM(qty_change), 0) FROM stock_movements WHERE product_id = ?", (single_id,)).fetchone()[0]
    assert_cond(pack_stock == 1 and single_stock == 20, f"Unexpected break-pack stock: pack={pack_stock}, single={single_stock}")
    print("[PASS] Break-pack stock action")

    # 5. Open shift + Cash sale + Credit sale + Payment + Receipt check
    status, _, _ = client.post("/shift/open", {"amount": "500.00"})
    assert_cond(status == 302, f"Open shift failed: {status}")

    status, _, _ = client.post("/till/enter", {"entry": "6001111111111"})
    assert_cond(status == 302, f"Scan bread failed: {status}")
    status, _, body = client.post("/till/pay", {"method": "CASH", "amount": "20.00"})
    assert_cond(status == 302, f"Cash payment failed: {status} {body[:200]}")

    _, _, till_body = client.get("/till")
    assert_cond("R2.50" in till_body, "Expected R2.50 change on settled till screen")
    m = re.search(r"/sales/(\d+)/receipt", till_body)
    assert_cond(m is not None, "Receipt link missing on settled till screen")
    sale_id = m.group(1)

    status, _, receipt_body = client.get(f"/sales/{sale_id}/receipt")
    assert_cond(status == 200 and shop_name in receipt_body and "TOTAL" in receipt_body, "Receipt missing expected English content")
    assert_cond("VAT" not in receipt_body and "Tax Invoice" not in receipt_body, "Receipt unexpectedly contains VAT/tax wording")

    client.post("/till/next", {})
    client.post("/till/enter", {"entry": "15.00"})
    status, _, body = client.post(
        "/till/pay",
        {
            "method": "CREDIT",
            "customer_name": "Nomsa",
            "customer_phone": "0821234567",
            "manager_name": owner,
            "manager_pin": pin,
        },
    )
    assert_cond(status == 302, f"Credit sale failed: {status} {body[:200]}")

    with sqlite3.connect(db_path) as conn:
        cust_id = conn.execute("SELECT id FROM customers WHERE name = 'Nomsa'").fetchone()[0]
    status, _, _ = client.post(f"/credit/{cust_id}/payment", {"amount": "10.00"})
    assert_cond(status == 302, f"Credit payment failed: {status}")
    print("[PASS] Till sales, credit & English receipt")

    # 6. Reports (Daily, Weekly, Monthly, Price changes)
    for path in ("/report", "/report/period?range=7", "/report/period?range=30", "/report/prices"):
        status, _, body = client.get(path)
        assert_cond(status == 200, f"Report {path} returned {status}")
    print("[PASS] Daily, period & price-change reports")

    # 7. Multi-language switch + verify receipts stay strictly English
    client.post("/till/next", {})
    status, _, _ = client.post("/account/language", {"language": "gu"})
    assert_cond(status == 302, "Language switch to gu failed")
    _, _, till_gu = client.get("/till")
    assert_cond("રોકડ" in till_gu, "Till did not render Gujarati Cash button")
    _, _, receipt_gu = client.get(f"/sales/{sale_id}/receipt")
    assert_cond("TOTAL" in receipt_gu and "Cash" in receipt_gu, "Receipt failed to stay English under Gujarati UI")

    status, _, _ = client.post("/account/language", {"language": "hi-Latn"})
    assert_cond(status == 302, "Language switch to hi-Latn failed")
    _, _, till_hi_latn = client.get("/till")
    assert_cond("Nakad" in till_hi_latn, "Till did not render Romanised Hindi Cash button")

    client.post("/account/language", {"language": language})
    print("[PASS] Multi-language switch (receipt stays English)")

    # 8. Cash-up, Audit log & Health checks
    # Float 500 + Cash sale 17.50 + Credit payment 10.00 = 527.50 expected cash, 0.00 card
    status, headers, body = client.post("/shift/close", {"amount": "527.50", "card": "0"})
    assert_cond(status == 302 and headers.get("Location", "").startswith("/shift/"), f"Cash-up failed: {status}")
    status, _, shift_body = client.get(headers["Location"])
    assert_cond(status == 200 and "R0.00" in shift_body, f"Cash-up result did not balance cleanly: {status}")

    status, _, audit_body = client.get("/audit")
    assert_cond(status == 200 and "Cash up" in audit_body, "Audit log missing cash-up entry")
    status, _, checks_body = client.get("/checks")
    assert_cond(status == 200 and "Backup" in checks_body, "Health checks page failed")
    print("[PASS] Cash-up & health checks")


def main() -> int:
    parser = argparse.ArgumentParser(description="Automate Spaza POS end-to-end setup and verification.")
    parser.add_argument("--dir", type=Path, default=None, help="Target working directory (default: temporary directory if --verify, else repo root)")
    parser.add_argument("--port", type=int, default=0, help="Port to bind on 127.0.0.1 (0 = auto free port)")
    parser.add_argument("--shop-name", default="Spaza Shop", help="Shop name for setup")
    parser.add_argument("--owner", default="Owner", help="Initial owner name")
    parser.add_argument("--pin", default="4826", help="Initial owner PIN (4+ non-obvious digits)")
    parser.add_argument("--passphrase", default="fresh bread at dawn 2026", help="Backup passphrase (12+ chars)")
    parser.add_argument("--language", default="en", choices=["en", "gu", "gu-Latn", "hi", "hi-Latn"], help="Owner UI language")
    parser.add_argument("--fresh", action="store_true", help="Wipe data/ and backups/ inside --dir before setup (refused on repo root)")
    parser.add_argument("--verify", action="store_true", help="Run full multi-phase E2E verification after setup")
    parser.add_argument("--serve", action="store_true", help="Keep the server running in the foreground after setup/verification")
    args = parser.parse_args()

    temp_dir: Path | None = None
    if args.dir is None:
        if args.verify and not args.serve:
            temp_dir = Path(tempfile.mkdtemp(prefix="spaza-pos-e2e-"))
            target_dir = temp_dir
        else:
            target_dir = REPO_ROOT
    else:
        target_dir = args.dir.resolve()

    if args.fresh and target_dir.resolve() == REPO_ROOT.resolve():
        print("Refusing --fresh against the repository root to protect live shop data. Pass --dir <folder>.", file=sys.stderr)
        return 2

    port = args.port if args.port > 0 else (3000 if target_dir.resolve() == REPO_ROOT.resolve() else pick_free_port())

    ensure_node_modules()
    prepare_workdir(target_dir, port, fresh=args.fresh)

    proc = start_server(target_dir, port)
    try:
        client = PosClient(f"http://127.0.0.1:{port}")
        run_first_time_setup(
            client,
            target_dir,
            shop_name=args.shop_name,
            owner=args.owner,
            pin=args.pin,
            passphrase=args.passphrase,
            language=args.language,
        )
        if args.verify:
            run_full_verification(
                client,
                target_dir,
                shop_name=args.shop_name,
                owner=args.owner,
                pin=args.pin,
                language=args.language,
            )
            print("E2E SETUP & VERIFICATION PASSED")
        else:
            print(f"SETUP COMPLETE: http://127.0.0.1:{port}")

        if args.serve:
            print(f"Spaza POS running at http://127.0.0.1:{port} (Press Ctrl+C to stop)")
            try:
                signal.pause()
            except KeyboardInterrupt:
                pass
    finally:
        stop_server(proc)
        if temp_dir is not None and not args.serve:
            shutil.rmtree(temp_dir, ignore_errors=True)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

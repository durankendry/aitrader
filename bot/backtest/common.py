"""Shared helpers: settings, paths and report writing for the backtest scripts.

Settings are read the same way as the Node bot (first one wins): real environment
variables, bot/.env, then the locked-down secrets file (AITRADER_SECRETS, default
D:\\obsid\\secrets\\aitrader.env). Keys are never printed or written anywhere.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

BOT_DIR = Path(__file__).resolve().parent.parent


def _load_env_file(path: Path) -> None:
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*(#.*)?$", line)
        if m and m.group(1) not in os.environ:
            os.environ[m.group(1)] = m.group(2).strip("\"'")


def load_settings() -> None:
    _load_env_file(BOT_DIR / ".env")
    _load_env_file(Path(os.environ.get("AITRADER_SECRETS", r"D:\obsid\secrets\aitrader.env")))


def data_dir() -> Path:
    """Where bars and HTML reports live (outside the vault, so Sync doesn't upload big files)."""
    return Path(os.environ.get("BACKTEST_DATA_DIR", r"D:\obsid\data"))


def vault_dir() -> Path | None:
    """AIBotTrader folder in the Obsidian vault, or None when it isn't on this PC."""
    p = Path(os.environ.get("VAULT_DIR", r"D:\obsid\Kenai Vault\AIBotTrader"))
    return p if p.is_dir() else None


def write_note(subfolder: str, name: str, body: str) -> Path | None:
    """Write a markdown note into the vault. Returns its path, or None when there is no vault."""
    v = vault_dir()
    if v is None:
        return None
    folder = v / subfolder
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{name}.md"
    path.write_text(body, encoding="utf-8")
    return path


def md_table(headers: list[str], rows: list[list[object]]) -> str:
    out = ["| " + " | ".join(headers) + " |", "|" + "---|" * len(headers)]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)

"""Map collected forum snapshot directories to stable workbench URL segments."""
from pathlib import Path
import re


def archive_batches(directory: Path):
    batches = []
    for root in directory.glob("淘股吧原帖*"):
        match = re.fullmatch(r"淘股吧原帖(?:-(batch[0-9]+))?", root.name)
        if match and root.is_dir():
            label = match[1] or "first"
            if not (root / "原帖检索.sqlite").is_file():
                raise FileNotFoundError(root / "原帖检索.sqlite")
            batches.append((label, root))
    if not batches:
        raise FileNotFoundError(f"未找到淘股吧原帖或淘股吧原帖-batchN 归档目录：{directory}")
    return sorted(batches, key=lambda pair: -1 if pair[0] == "first" else int(pair[0][5:]))

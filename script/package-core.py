"""Package the compiled Windows Core together with its matching sandbox runtime."""
import argparse
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arch", choices=("x64", "arm64"), default="x64")
    parser.add_argument("--input", type=Path, help="Directory containing the compiled Core packages")
    parser.add_argument("--output", type=Path, help="Destination ZIP file")
    args = parser.parse_args()
    arch = args.arch
    root = Path(__file__).resolve().parent.parent
    binary = (args.input or root / "packages" / "cli" / "dist") / f"cli-windows-{arch}" / "bin"
    for name in ("opencode.exe", "sandbox/wxc-exec.exe", "sandbox/mxc_ffi.dll"):
        file = binary / name
        if not file.is_file() or not file.stat().st_size:
            parser.error(f"Missing compiled Core file: {file}")
    files = sorted(path for path in (binary / "sandbox").rglob("*") if path.is_file())
    output = args.output
    if output is None:
        version = json.loads((binary.parent / "package.json").read_text(encoding="utf-8")).get("version")
        if not isinstance(version, str) or not re.fullmatch(r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?", version):
            parser.error(f"Invalid Core version in {binary.parent / 'package.json'}")
        output = root / "dist" / "core" / f"Concorde-core-windows-{arch}-{version}.zip"
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=output.parent, delete=False) as staged:
        staging_path = Path(staged.name)
    try:
        with ZipFile(staging_path, "w", ZIP_DEFLATED, compresslevel=6) as archive:
            archive.write(binary / "opencode.exe", "concorde.exe")
            for file in files:
                archive.write(file, file.relative_to(binary))
            for name in ("LICENSE", "README.md"):
                archive.write(root / name, name)
        staging_path.replace(output)
    finally:
        staging_path.unlink(missing_ok=True)
    print(output)


if __name__ == "__main__":
    main()

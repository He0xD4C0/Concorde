"""Write a deterministic CLI tar.gz archive using the Python standard library."""
import argparse
import gzip
from pathlib import Path
import tarfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("root", type=Path)
    parser.add_argument("entries", nargs="+")
    args = parser.parse_args()

    def normalize(entry):
        entry.mtime = entry.uid = entry.gid = 0
        entry.uname = entry.gname = ""
        name = Path(entry.name).name
        entry.mode = 0o644 if name in {"LICENSE", "LICENSE.md", "README.md"} or name.endswith(".so") else 0o755
        return entry

    with args.output.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as archive:
                for name in sorted(args.entries):
                    archive.add(args.root / name, arcname=name, filter=normalize)


if __name__ == "__main__":
    main()

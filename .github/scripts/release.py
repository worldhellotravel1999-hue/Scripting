#!/usr/bin/env python3
"""Validate, package and publish the Scripting scripts in this repository.

Usage:
  python3 .github/scripts/release.py validate
  python3 .github/scripts/release.py build <output-dir>
  python3 .github/scripts/release.py publish <packages-dir>

The repository uses the multi-script layout: a root ``scripting-repo.json``
maps each script directory to a stable slug.  ``build`` writes one
deterministic ``<slug>.scripting`` archive per script; ``publish`` uploads them
to the rolling ``latest`` GitHub release so the stable download URL
``https://github.com/<owner>/<repo>/releases/download/latest/<slug>.scripting``
always resolves to the newest build.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "scripting-repo.json"
TAG = "latest"
SLUG_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
SEMVER_RE = re.compile(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?")
TAG_RE = re.compile(r"[a-z0-9-]{1,24}")
EXCLUDED_DIRS = {"__pycache__", "node_modules", ".git"}
EXCLUDED_FILES = {".DS_Store", ".gitkeep"}
MAX_SCRIPT_BYTES = 20 * 1024 * 1024


def fail(message: str) -> None:
    raise SystemExit(f"error: {message}")


def unique_pairs(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            fail(f"duplicate JSON key: {key}")
        out[key] = value
    return out


def load_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_pairs)
    except (OSError, json.JSONDecodeError) as exc:
        fail(f"{path.relative_to(ROOT)}: {exc}")


def manifest():
    data = load_json(MANIFEST)
    if data.get("schemaVersion") != 1:
        fail("scripting-repo.json: schemaVersion must be 1")
    entries = data.get("scripts")
    if not isinstance(entries, list) or not entries:
        fail("scripting-repo.json: scripts must be a non-empty array")
    out = []
    seen_slugs = set()
    seen_paths = set()
    for index, item in enumerate(entries):
        if not isinstance(item, dict):
            fail(f"scripting-repo.json: scripts[{index}] must be an object")
        slug = item.get("slug")
        path = item.get("path")
        if not isinstance(slug, str) or not SLUG_RE.fullmatch(slug) or not 2 <= len(slug) <= 48:
            fail(f"scripting-repo.json: scripts[{index}] has an invalid slug")
        if slug in seen_slugs:
            fail(f"scripting-repo.json: duplicate slug {slug}")
        if (
            not isinstance(path, str)
            or not path
            or path.startswith(("/", "."))
            or "\\" in path
            or any(part in ("", ".", "..") for part in path.split("/"))
        ):
            fail(f"scripting-repo.json: scripts[{index}] has an invalid path")
        if path.casefold() in seen_paths:
            fail(f"scripting-repo.json: duplicate path {path}")
        tags = item.get("tags", [])
        if (
            not isinstance(tags, list)
            or len(tags) > 8
            or any(not isinstance(tag, str) or not TAG_RE.fullmatch(tag) for tag in tags)
        ):
            fail(f"scripting-repo.json: invalid tags for {path}")
        folder = ROOT / path
        if not folder.is_dir() or folder.is_symlink():
            fail(f"missing script directory: {path}")
        seen_slugs.add(slug)
        seen_paths.add(path.casefold())
        out.append({"slug": slug, "path": path, "tags": list(tags)})
    return out


def script_files(folder: Path):
    files = {}
    seen = set()
    for dirpath, dirnames, filenames in os.walk(folder):
        dirnames[:] = sorted(d for d in dirnames if d not in EXCLUDED_DIRS)
        for name in sorted(filenames):
            path = Path(dirpath) / name
            if path.is_symlink():
                fail(f"symlink not allowed: {path.relative_to(ROOT)}")
            if name in EXCLUDED_FILES:
                continue
            rel = path.relative_to(folder).as_posix()
            key = rel.casefold()
            if key in seen:
                fail(f"case-insensitive duplicate path: {rel}")
            seen.add(key)
            data = path.read_bytes()
            if data.startswith(b"version https://git-lfs.github.com/spec/v1\n"):
                fail(f"unresolved LFS pointer: {path.relative_to(ROOT)}")
            files[rel] = data
    if not files:
        fail(f"no files in {folder.relative_to(ROOT)}")
    return files


def validate_script(entry, files):
    if "script.json" not in files:
        fail(f"{entry['path']}: missing script.json")
    meta = json.loads(files["script.json"].decode("utf-8"), object_pairs_hook=unique_pairs)
    where = entry["path"]
    for key in ("name", "icon", "color"):
        if not isinstance(meta.get(key), str) or not meta[key].strip():
            fail(f"{where}/script.json: missing {key}")
    if not SEMVER_RE.fullmatch(str(meta.get("version", ""))):
        fail(f"{where}/script.json: invalid version {meta.get('version')!r}")
    entry_file = meta.get("entry") or "index.tsx"
    if entry_file not in files:
        fail(f"{where}: entry file missing: {entry_file}")
    summary = (meta.get("localizedDescriptions") or {}).get("en") or meta.get("description")
    if not isinstance(summary, str) or not summary.strip():
        fail(f"{where}/script.json: missing description")
    total = sum(len(v) for v in files.values())
    if total > MAX_SCRIPT_BYTES:
        fail(f"{where}: script directory exceeds {MAX_SCRIPT_BYTES} bytes")
    return meta


def validate() -> None:
    entries = manifest()
    listed = {entry["path"] for entry in entries}
    for folder in sorted(ROOT.iterdir()):
        if not folder.is_dir() or folder.name.startswith("."):
            continue
        if folder.name in EXCLUDED_DIRS:
            continue
        if (folder / "script.json").is_file() and folder.name not in listed:
            fail(f"directory with script.json is not listed in scripting-repo.json: {folder.name}")
    for entry in entries:
        files = script_files(ROOT / entry["path"])
        meta = validate_script(entry, files)
        print(f"ok  {entry['slug']:12s} {entry['path']}  {meta['name']} {meta['version']}  ({len(files)} files)")


def build(outdir: Path) -> None:
    outdir.mkdir(parents=True, exist_ok=True)
    report = []
    for entry in manifest():
        files = script_files(ROOT / entry["path"])
        meta = validate_script(entry, files)
        archive = outdir / f"{entry['slug']}.scripting"
        if archive.exists():
            archive.unlink()
        with ZipFile(archive, "x") as zf:
            for rel in sorted(files):
                info = ZipInfo(rel, (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                zf.writestr(info, files[rel], compress_type=ZIP_DEFLATED, compresslevel=9)
        with ZipFile(archive) as zf:
            if zf.namelist() != sorted(files) or any(zf.read(k) != files[k] for k in files):
                fail(f"archive verification failed: {archive}")
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        report.append(
            {
                "slug": entry["slug"],
                "path": entry["path"],
                "name": meta["name"],
                "version": meta["version"],
                "files": len(files),
                "bytes": archive.stat().st_size,
                "sha256": digest,
            }
        )
        print(f"{digest}  {archive.name}  {meta['name']} {meta['version']}")
    payload = {
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "scripts": report,
    }
    (outdir / "packages.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def run(*args: str) -> str:
    return subprocess.run(args, check=True, text=True, capture_output=True).stdout.strip()


def gh_json(*args: str):
    return json.loads(run("gh", "api", *args))


def find_release(repo: str):
    """Return the rolling release (drafts included) or None."""
    data = json.loads(run("gh", "api", f"repos/{repo}/releases?per_page=100"))
    for item in data:
        if isinstance(item, dict) and item.get("tag_name") == TAG:
            return item
    return None


def release_notes(repo: str, head: str, packages) -> str:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    lines = [
        f"Rolling release of `.scripting` packages · updated {now} · [{head[:7]}](https://github.com/{repo}/commit/{head})",
        "",
        "| Script | File | SHA-256 |",
        "| --- | --- | --- |",
    ]
    for slug, name, version, digest in packages:
        lines.append(f"| {name} {version} | `{slug}.scripting` | `{digest}` |")
    lines.extend(
        [
            "",
            "Install with the import link:",
            "",
            "```",
            f"https://scripting.fun/import_scripts?urls=%5B%22https://github.com/{repo}/releases/download/{TAG}/<slug>.scripting%22%5D",
            "```",
        ]
    )
    return "\n".join(lines) + "\n"


def publish(outdir: Path) -> None:
    repo = os.environ.get("GH_REPO") or os.environ.get("GITHUB_REPOSITORY")
    if not repo:
        fail("GH_REPO or GITHUB_REPOSITORY is required")
    head = run("git", "rev-parse", "HEAD")
    main_sha = run("gh", "api", f"repos/{repo}/commits/main", "--jq", ".sha")
    if main_sha != head:
        fail(f"main moved during packaging ({main_sha[:7]} != {head[:7]}); re-run the workflow")

    packages = sorted(outdir.glob("*.scripting"))
    if not packages:
        fail("no packages to publish")
    digests = {
        p.name: "sha256:" + hashlib.sha256(p.read_bytes()).hexdigest() for p in packages
    }

    summary = []
    for entry in manifest():
        meta = load_json(ROOT / entry["path"] / "script.json")
        slug = entry["slug"]
        summary.append((slug, meta["name"], meta["version"], digests[f"{slug}.scripting"]))

    existing = find_release(repo)
    if existing is None:
        run(
            "gh",
            "api",
            "-X",
            "POST",
            f"repos/{repo}/releases",
            "-f",
            f"tag_name={TAG}",
            "-f",
            f"target_commitish={head}",
            "-f",
            "name=Latest",
            "-f",
            "body=Rolling release of .scripting packages.",
            "-F",
            "draft=true",
            "--jq",
            ".id",
        )

    pending = list(packages)
    for delay in (0, 3, 10, 20):
        time.sleep(delay)
        subprocess.run(
            ["gh", "release", "upload", TAG, *[str(p) for p in pending], "--clobber", "--repo", repo],
            check=True,
        )
        data = find_release(repo)
        remote = {a["name"]: a.get("digest") for a in (data or {}).get("assets", []) if a.get("state") == "uploaded"}
        pending = [p for p in pending if remote.get(p.name) != digests[p.name]]
        if not pending:
            break
    if pending:
        fail(f"unverified uploads: {[p.name for p in pending]}")

    data = find_release(repo)
    if data is None:
        fail("rolling release not found after upload")
    if data.get("draft"):
        run("gh", "api", "-X", "PATCH", f"repos/{repo}/releases/{data['id']}", "-F", "draft=false", "-F", "make_latest=true", "--jq", ".id")

    for p in packages:
        url = f"https://github.com/{repo}/releases/download/{TAG}/{p.name}"
        verified = False
        for delay in (0, 3, 10, 20):
            time.sleep(delay)
            try:
                body = subprocess.check_output(["curl", "-fsSL", "--max-time", "90", url])
            except subprocess.CalledProcessError:
                continue
            if "sha256:" + hashlib.sha256(body).hexdigest() == digests[p.name]:
                verified = True
                break
        if not verified:
            fail(f"download verification failed: {url}")

    run("gh", "api", "-X", "PATCH", f"repos/{repo}/git/refs/tags/{TAG}", "-f", f"sha={head}", "-F", "force=true")
    run(
        "gh",
        "api",
        "-X",
        "PATCH",
        f"repos/{repo}/releases/{data['id']}",
        "-f",
        f"name=Latest · {head[:7]}",
        "-f",
        f"body={release_notes(repo, head, summary)}",
        "--jq",
        ".id",
    )
    print(f"Published {len(packages)} packages to release {TAG} ({head[:7]}).")


def main(argv) -> None:
    if len(argv) < 2 or argv[1] not in ("validate", "build", "publish"):
        fail("usage: release.py validate | build <output-dir> | publish <packages-dir>")
    command = argv[1]
    if command == "validate":
        validate()
    elif command == "build":
        if len(argv) < 3:
            fail("build requires an output directory")
        build(Path(argv[2]))
    else:
        if len(argv) < 3:
            fail("publish requires the packages directory")
        publish(Path(argv[2]))


if __name__ == "__main__":
    main(sys.argv)

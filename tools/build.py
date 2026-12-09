#!/usr/bin/env python3
"""Builds the distributable flavours of SlideSOS.

    dist/firefox/               Manifest V2 build (about:debugging / web-ext sign)
    dist/chromium/              Manifest V3 build (Chrome / Edge Load unpacked)
    dist/slidesos-chromium.zip
    dist/slidesos-firefox.zip
    dist/slidesos-firefox.xpi   (unsigned XPI for Dev/Nightly or web-ext sign)
    dist/slidesos-windows-helper.zip (optional local LibreOffice integration)

Both packages share everything except the manifest, background script, and icons,
so the sources stay single copy.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")
PACKAGE_PREFIX = "slidesos"

SHARED = ["ui", "pdfjs", "popup", "icons"]
HELPER_FILES = ["Converter.cs", "build.ps1", "install.ps1", "README.md"]

IGNORED_SUFFIXES = (".map", ".DS_Store")
IGNORED_DIRS = {"plan", "tools", "dist", "sample", ".git", ".github"}

VARIANTS = {
    "firefox": {
        "manifest": "manifest.json",
        "background_include": ["background/background.js"],
        "icons_include": ["icons/icon.svg", "icons/icon-light.svg"],
    },
    "chromium": {
        "manifest": "manifest.chromium.json",
        "background_include": ["background/background.chromium.js"],
        "icons_include": [
            "icons/icon-16.png",
            "icons/icon-32.png",
            "icons/icon-48.png",
            "icons/icon-128.png",
        ],
    },
}


def validate_manifests() -> str:
    versions: dict[str, str] = {}
    for target, cfg in VARIANTS.items():
        manifest_path = os.path.join(ROOT, cfg["manifest"])
        with open(manifest_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        version = str(data.get("version", "")).strip()
        if not version:
            raise ValueError(f"{cfg['manifest']} is missing a version field")
        versions[target] = version

    unique = set(versions.values())
    if len(unique) != 1:
        raise ValueError(f"Manifest version mismatch: {versions}")
    return unique.pop()


def copy_tree(source: str, target: str) -> None:
    if not os.path.isdir(source):
        return
    os.makedirs(target, exist_ok=True)
    for name in os.listdir(source):
        if name in IGNORED_DIRS or name.endswith(IGNORED_SUFFIXES):
            continue
        src = os.path.join(source, name)
        dst = os.path.join(target, name)
        if os.path.isdir(src):
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)


def build_variant(name: str) -> str:
    variant = VARIANTS[name]
    out = os.path.join(DIST, name)
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out, exist_ok=True)

    for directory in SHARED:
        copy_tree(os.path.join(ROOT, directory), os.path.join(out, directory))

    shutil.copy2(os.path.join(ROOT, variant["manifest"]), os.path.join(out, "manifest.json"))

    # Apache-2.0 requires the license (and notices) to travel with the build.
    for name_in_root in ("LICENSE", "NOTICE"):
        root_file = os.path.join(ROOT, name_in_root)
        if os.path.exists(root_file):
            shutil.copy2(root_file, os.path.join(out, name_in_root))

    # Only the background script / icons that this browser actually uses.
    background_dir = os.path.join(out, "background")
    os.makedirs(background_dir, exist_ok=True)
    for relative in variant["background_include"]:
        shutil.copy2(os.path.join(ROOT, relative), os.path.join(out, relative))

    icons_dir = os.path.join(out, "icons")
    keep = {os.path.basename(path) for path in variant["icons_include"]}
    for name_in_icons in os.listdir(icons_dir):
        if name_in_icons not in keep:
            os.remove(os.path.join(icons_dir, name_in_icons))

    print(f"  {name:9s} -> {os.path.relpath(out, ROOT)}")
    return out


def zip_folder(folder: str, archive: str) -> float:
    if os.path.exists(archive):
        os.remove(archive)
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        for root, _, files in os.walk(folder):
            for filename in sorted(files):
                path = os.path.join(root, filename)
                arcname = os.path.relpath(path, folder).replace(os.sep, "/")
                bundle.write(path, arcname)
    return os.path.getsize(archive) / (1024 * 1024)


def zip_variant(name: str, folder: str) -> list[str]:
    outputs: list[str] = []
    archive = os.path.join(DIST, f"{PACKAGE_PREFIX}-{name}.zip")
    size = zip_folder(folder, archive)
    print(f"  {name:9s} -> {os.path.relpath(archive, ROOT)} ({size:.1f} MB)")
    outputs.append(archive)

    if name == "firefox":
        xpi = os.path.join(DIST, f"{PACKAGE_PREFIX}-firefox.xpi")
        shutil.copy2(archive, xpi)
        print(f"  {'firefox':9s} -> {os.path.relpath(xpi, ROOT)} ({size:.1f} MB, unsigned XPI)")
        outputs.append(xpi)

    return outputs


def clean_legacy_archives() -> None:
    if not os.path.isdir(DIST):
        return
    for old_name in (
        "pdf-explainer-chromium.zip",
        "pdf-explainer-firefox.zip",
        "pdf-explainer-firefox.xpi",
    ):
        old_path = os.path.join(DIST, old_name)
        if os.path.exists(old_path):
            os.remove(old_path)


def zip_windows_helper() -> None:
    archive = os.path.join(DIST, f"{PACKAGE_PREFIX}-windows-helper.zip")
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        for filename in HELPER_FILES:
            bundle.write(os.path.join(ROOT, "native", filename), filename)
        for filename in ("LICENSE", "NOTICE"):
            bundle.write(os.path.join(ROOT, filename), filename)
    print(f"  windows   -> {os.path.relpath(archive, ROOT)}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--only",
        choices=sorted([*VARIANTS, "windows-helper"]),
        action="append",
        help="build a single target (may be repeated)",
    )
    args = parser.parse_args()

    version = validate_manifests()
    targets = args.only or [*VARIANTS, "windows-helper"]
    browsers = [target for target in targets if target in VARIANTS]
    os.makedirs(DIST, exist_ok=True)
    clean_legacy_archives()

    print(f"SlideSOS v{version}")
    print("Building:")
    for target in browsers:
        build_variant(target)

    print("Packaging:")
    for target in browsers:
        zip_variant(target, os.path.join(DIST, target))
    if "windows-helper" in targets:
        zip_windows_helper()

    if browsers:
        print("\nDistribution quick notes:")
    if "chromium" in targets:
        print("  - Chrome / Edge / Brave (zero-auth permanent install):")
        print("    Load unpacked dist/chromium or unzip dist/slidesos-chromium.zip")
    if "firefox" in targets:
        print("  - Firefox (one-time self-sign for friends):")
        print("    npx web-ext sign --channel=unlisted --source-dir dist/firefox --api-key ... --api-secret ...")


if __name__ == "__main__":
    main()

#!/usr/bin/env bash
# All inputs stay local. Nothing is uploaded to a registry.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 tools/check-packages.py build/dist
python3 tools/release.py

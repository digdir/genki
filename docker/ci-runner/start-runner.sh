#!/usr/bin/env bash
set -euo pipefail
cd /home/runner
exec ./run.sh --jitconfig "$1"

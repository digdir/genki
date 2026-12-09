#!/bin/sh
set -eu
find /cache -mindepth 1 -maxdepth 1 -exec rm -rf {} +
echo "genki cache purged"

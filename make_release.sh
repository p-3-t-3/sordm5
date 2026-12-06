#!/bin/bash

set -e

PROJECT=$(basename "$PWD")
DATE=$(date +"%Y%m%d_%H%M")
ZIP="${PROJECT}_${DATE}.zip"

echo
echo "=== $PROJECT ==="

find . -name ".DS_Store" -delete
find . -name "._*" -delete
dot_clean . >/dev/null 2>&1 || true

rm -f "../$ZIP"

COPYFILE_DISABLE=1 \
ditto -c -k --keepParent \
. "../$ZIP"

echo
echo "Hotovo:"
echo "../$ZIP"

echo
zipinfo "../$ZIP"

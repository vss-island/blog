#!/bin/sh
# Builds the site into blood/site, which Cloudflare publishes on this branch. Files from static/ are left out.
set -eu
cd "$(dirname "$0")"
rm -rf site
blood run -- .. site
(cd ../static && find . -type f) | while read -r file; do rm "site/$file"; done
find site -type d -empty -delete

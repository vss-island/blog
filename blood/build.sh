#!/bin/sh
# Builds the site into blood/site. Files from static/ are left out, because Cloudflare adds them itself.
set -eu
cd "$(dirname "$0")"
rm -rf site
blood run -- .. site
(cd ../static && find . -type f) | while read -r file; do rm "site/$file"; done
find site -type d -empty -delete

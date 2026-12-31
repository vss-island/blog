#!/bin/sh
# Builds the whole site into blood/site, which Cloudflare publishes.
set -eu
cd "$(dirname "$0")"
rm -rf site
blood run -- .. site

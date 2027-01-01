#!/bin/sh
# Runs the version of Bloodpress that this blog is built with, and gets it first if it isn't here yet.
#   blood/bloodpress.sh build    the whole site, in blood/site, which Cloudflare publishes
#   blood/bloodpress.sh serve    the site at http://localhost:3000, which follows your changes
#   blood/bloodpress.sh check    looks for mistakes without writing anything
#   blood/bloodpress.sh test     tests the theme
set -eu
COMMIT=dc29f07002e19df6ffc1f52aab88443c70c8e389  # Blood 0.0.30
cd "$(dirname "$0")/.."
command=${1:-build}
[ $# -eq 0 ] || shift

home="${XDG_CACHE_HOME:-$HOME/.cache}/vsslog/bloodpress-$COMMIT"
if [ ! -x "$home/bloodpress" ]; then
    mkdir -p "$home"
    git -C "$home" init -q
    git -C "$home" fetch -q --depth 1 https://github.com/vss-island/bloodpress "$COMMIT"
    git -C "$home" checkout -q -f FETCH_HEAD
    (cd "$home" && blood build -o bloodpress)
fi

case $command in
test)
    # The theme needs Bloodpress's `press` files beside it, so test a copy.
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    mkdir "$work/press" "$work/theme"
    cp "$home"/press/*.blood "$work/press"
    cp blood/theme.blood blood/theme_tests.blood "$work/theme"
    echo 'Workspace { members: ["press", "theme"] }' >"$work/workspace.blood"
    echo 'Package { name: "press", caps: [] }' >"$work/press/package.blood"
    echo 'Package { name: "theme", caps: [], deps: [Dep { name: "press", caps: [] }] }' >"$work/theme/package.blood"
    cd "$work"
    blood check
    blood test
    ;;
build)
    has_out=0
    for arg in "$@"; do
        if [ "$arg" = "--out" ]; then has_out=1; fi
    done
    if [ "$has_out" -eq 0 ] && [ ! -f blood/site/.bloodpress-files ]; then
        rm -rf blood/site
    fi
    "$home/bloodpress" build . "$@"
    ;;
*)
    "$home/bloodpress" "$command" . "$@"
    ;;
esac

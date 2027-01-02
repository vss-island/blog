#!/bin/sh
# Runs the version of Bloodpress that this blog is built with, and gets it first if it isn't here yet.
#   blood/bloodpress.sh build    the whole site, in blood/site, which Cloudflare publishes
#   blood/bloodpress.sh serve    the site at http://localhost:3000, which follows your changes
#   blood/bloodpress.sh check    looks for mistakes without writing anything
#   blood/bloodpress.sh test     tests the theme
set -eu
COMMIT=96fdc3cee1e973d2277e0ad17ae4b4f53ee37122  # Blood 0.0.30
cd "$(dirname "$0")/.."
command=${1:-build}
[ $# -eq 0 ] || shift

home="${XDG_CACHE_HOME:-$HOME/.cache}/vsslog/bloodpress-$COMMIT"
blood_bin="${BLOOD_BIN:-$(command -v blood 2>/dev/null || echo "$HOME/.blood/bin/blood")}"
find_wasm_ld() {
    if [ -n "${BLOOD_WASM_LD:-}" ]; then
        echo "$BLOOD_WASM_LD"
        return 0
    fi
    if command -v wasm-ld >/dev/null 2>&1; then
        command -v wasm-ld
        return 0
    fi
    if [ -x /opt/homebrew/opt/lld/bin/wasm-ld ]; then
        echo /opt/homebrew/opt/lld/bin/wasm-ld
        return 0
    fi
    if [ -x /usr/local/opt/lld/bin/wasm-ld ]; then
        echo /usr/local/opt/lld/bin/wasm-ld
        return 0
    fi
    for cand in "$HOME"/.rustup/toolchains/stable-*/lib/rustlib/*/bin/gcc-ld/wasm-ld; do
        if [ -x "$cand" ]; then
            echo "$cand"
            return 0
        fi
    done
    best=$(ls -1d "$HOME"/.rustup/toolchains/*/lib/rustlib/*/bin/gcc-ld/wasm-ld 2>/dev/null | (sort -Vr 2>/dev/null || sort -r) | head -n 1 || true)
    if [ -n "$best" ] && [ -x "$best" ]; then
        echo "$best"
        return 0
    fi
    return 1
}

build_wasm() {
    if [ ! -f blood/web/package.blood ]; then return 0; fi
    if ! wasm_ld=$(find_wasm_ld); then
        echo "error: wasm-ld not found (install lld or set BLOOD_WASM_LD)" >&2
        return 1
    fi
    mkdir -p static/wasm
    (cd blood/web && BLOOD_WASM_LD="$wasm_ld" "$blood_bin" build voyage_web.root --target wasm32-unknown-unknown --emit cdylib --opt z -o ../../static/wasm/voyage.wasm)
}

if [ ! -x "$home/bloodpress" ]; then
    mkdir -p "$home"
    git -C "$home" init -q
    git -C "$home" fetch -q --depth 1 https://github.com/vss-island/bloodpress "$COMMIT"
    git -C "$home" checkout -q -f FETCH_HEAD
    (cd "$home" && "$blood_bin" build -o bloodpress)
fi

case $command in
wasm)
    build_wasm
    ;;
check)
    if [ -f blood/web/package.blood ]; then
        (cd blood/web && "$blood_bin" check)
    fi
    "$home/bloodpress" check . "$@"
    ;;
serve)
    build_wasm
    "$home/bloodpress" serve . "$@"
    ;;
test)
    if [ -f blood/web/package.blood ]; then
        (cd blood/web && "$blood_bin" check && "$blood_bin" test --engine native)
    fi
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
    "$blood_bin" check
    "$blood_bin" test
    ;;
build)
    build_wasm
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

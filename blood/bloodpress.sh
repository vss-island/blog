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
    (cd blood/web && BLOOD_WASM_LD="$wasm_ld" "$blood_bin" build voyage_web.root --target wasm32-unknown-unknown --emit cdylib --opt 2 -o ../../static/wasm/voyage.wasm)
}

build_minify() {
    if [ ! -f blood/minify/package.blood ]; then return 0; fi
    if [ ! -x "$home/minify" ] || [ blood/minify/minify.blood -nt "$home/minify" ] || [ blood/minify/main.blood -nt "$home/minify" ]; then
        (cd blood/minify && "$blood_bin" build -o "$home/minify")
    fi
}

minify_site() {
    out_dir="$1"
    if [ ! -f blood/minify/package.blood ] || [ ! -d "$out_dir" ]; then return 0; fi
    build_minify
    css_files=$(find "$out_dir/assets/css" -maxdepth 1 -type f -name '*.css' 2>/dev/null || true)
    js_files=$(find "$out_dir/js" -maxdepth 1 -type f -name '*.js' 2>/dev/null || true)
    if [ -n "$css_files" ]; then
        # shellcheck disable=SC2086
        "$home/minify" --css $css_files
    fi
    if [ -n "$js_files" ]; then
        # shellcheck disable=SC2086
        "$home/minify" --js $js_files
    fi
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
    if [ -f blood/minify/package.blood ]; then
        (cd blood/minify && "$blood_bin" check && "$blood_bin" test --engine native)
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
    out_dir="blood/site"
    prev_out=0
    for arg in "$@"; do
        if [ "$prev_out" -eq 1 ]; then
            out_dir="$arg"
            prev_out=0
        elif [ "$arg" = "--out" ]; then
            has_out=1
            prev_out=1
        fi
    done
    if [ "$has_out" -eq 0 ] && [ ! -f blood/site/.bloodpress-files ]; then
        rm -rf blood/site
    fi
    "$home/bloodpress" build . "$@"
    minify_site "$out_dir"
    ;;
*)
    "$home/bloodpress" "$command" . "$@"
    ;;
esac

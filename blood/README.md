# The blog's theme

[Bloodpress](https://vsslog.dev/bloodpress/) turns the posts, project list, drawings, styles and scripts in this
repository into the site. `theme.blood` decides how every page looks, and `bloodpress.toml` in the main folder holds the
name, address and menu.

- **To publish:** merge a post or any other change into `main`. GitHub builds and tests pull requests without committing
  `site/`, then saves `site/` on `main` for Cloudflare Pages to publish.
- **To write a post:** add a file to `content/posts/`, starting like the ones there. `scene` picks its picture, `draft: true` hides it, and a post
  with a date in the future waits for the first build after that date.
- **To put a picture above a post:** `cover:` with `image`, and if you like `alt` and `caption`, under it.
- **Pictures, videos and sounds** go in `static/`. The build stops if a post shows one that isn't there or is on another site, or if a
  post starts with a setting that Bloodpress doesn't know, so nothing goes missing without a word. Drafts can show missing pictures.
- **To add a project:** add it to `agents`, `databases` or `docs` in `data/projects.yaml`. `story` and `finds` are what its island says when the ship arrives.
  `uses` is what it is built with. Each name there needs a picture in `layouts/_partials/tools/`, or the build stops.
- **In a page:** `intro` is the line under its title.
- **In a post:** besides Markdown, `{{< figure src="" alt="" caption="" >}}`, `{{< video src="" >}}` and
  `{{< audio src="" >}}` work, each on a line of its own.

## On your own computer

You need Git, Blood 0.0.30, Clang 16 or newer (Clang 18 or newer on Linux arm64; Apple Clang 17 or newer on macOS arm64), and `wasm-ld` (`lld`) to compile the browser WebAssembly module in `blood/web/`. Install `lld` with `brew install lld` (macOS) or `sudo apt-get install lld` (Ubuntu), or point `BLOOD_WASM_LD` at an existing `wasm-ld`.

```sh
blood/bloodpress.sh wasm     # compiles blood/web/ to static/wasm/voyage.wasm
blood/bloodpress.sh serve    # builds WASM, then serves the site at http://localhost:3000
blood/bloodpress.sh check    # checks blood/web/ and the site without writing files
blood/bloodpress.sh test     # tests blood/web/ and the theme
```

The first run downloads and builds Bloodpress, which takes a minute or less. `theme_tests.blood` holds the theme's
tests. GitHub runs them on pull requests and pushes to `main`, and a failure stops the build. Bloodpress has its own tests for reading posts.

The scripts on the map are tested in Chrome, against the built site: `blood/bloodpress.sh build`, then
`npm install && npm test`, in the main folder, with Node and Chrome installed. These tests are in `tests/`. GitHub runs
them too, before it saves the site.

`layouts/_partials/` holds the drawings, the page frame, the greeting and the share buttons. If `site/` has a merge
conflict, take either side: GitHub builds it again after the merge.

Blood and Bloodpress are very new and change often, so both are pinned: Bloodpress to a commit in `bloodpress.sh`, and
Blood in `.github/workflows/build.yml`. To move to a newer Bloodpress, change that commit.

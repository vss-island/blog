# The blog's builder

A small program in [Blood](https://blood-lang.org/) that turns the posts, project list, drawings, styles and scripts
in this repository into the site.

- **To publish:** push a post or any other change. GitHub builds the site and saves it in `site/`, and Cloudflare
  publishes that. Every branch gets its own test address.
- **To write a post:** add a file to `content/posts/`, starting like the ones there. `scene` picks its picture, `draft: true` hides it, and a post
  with a date in the future waits for the first build after that date.
- **To put a picture above a post:** `cover:` with `image`, and if you like `alt` and `caption`, under it.
- **Pictures, videos and sounds** go in `static/`. The build stops if a post shows one that isn't there or is on another site, or if a
  post starts with a setting the builder doesn't know, so nothing goes missing without a word. Drafts can show missing pictures.
- **To add a project:** add it to `agents`, `databases` or `docs` in `data/projects.yaml`. `story` and `finds` are what its island says when the ship arrives.
  `uses` is what it is built with. Each name there needs a picture in `layouts/_partials/tools/`, or the build stops.
- **In a page:** `intro` is the line under its title.
- **In a post:** besides Markdown, `{{< figure src="" alt="" caption="" >}}`, `{{< video src="" >}}` and
  `{{< audio src="" >}}` work, each on a line of its own.

## On your own computer

You need Blood 0.0.28 and Clang 16 or newer.

```sh
cd blood
blood test
blood run -- .. ../public     # the whole site, in public/
```

Tests sit beside the code they check, in `*_tests.blood`. `main_tests.blood` builds a tiny site in memory. GitHub runs
them on every push, and a failure stops the build.

The scripts on the map are tested in Chrome, against the built site: `npm install && npm test` in the main folder, with
Node and Chrome installed. These tests are in `tests/`. GitHub runs them too, before it saves the site.

`templates/` holds the page frame, the greeting and the share buttons. If `site/` has a merge conflict, take either
side: GitHub builds it again after the merge.

Blood is very new and changes often. The version is pinned in `package.blood` and `.github/workflows/build.yml`.

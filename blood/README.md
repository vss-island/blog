# The blog in Blood

An experiment: builds the blog with a small program written in [Blood](https://blood-lang.org/) instead of Hugo.
The live site still uses Hugo. Both read the same posts, project list, drawings, styles and scripts.

```sh
git submodule update --init   # the PaperMod styles
cd blood
blood test
blood run -- .. ../public     # writes the site to public/
```

It needs Blood 0.0.28 and Clang 16 or newer.

Not carried over from Hugo: tag and category pages, the `/posts/` list, the structured data for search engines,
publication dates in the page head, code highlighting, and shortcodes other than `figure` and `projects`.
`templates/` holds the page frame, the greeting and the share buttons, copied from the Hugo site's output.

## Test address

Cloudflare builds this branch with Hugo, so `hugo.yaml` here makes no pages of its own and publishes `blood/site` as it is.
Run `./preview.sh` and commit `site/` after a change. Don't merge that part: it would switch the live site to this version.

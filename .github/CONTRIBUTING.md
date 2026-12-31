# Contributing

Thanks for helping with [vsslog.dev](https://vsslog.dev). Fixes for typos, broken links and bugs are welcome, and so are
ideas.

## Questions, bugs and ideas

- **A question:** write to [me@vsslog.dev](mailto:me@vsslog.dev) or [@vss_96](https://twitter.com/vss_96) on Twitter.
- **A bug or an idea:** check the [open issues](https://github.com/vss-island/blog/issues) first, then
  [open a new one](https://github.com/vss-island/blog/issues/new/choose).
- **A security problem:** don't open an issue. Follow the [security policy](SECURITY.md).

For anything bigger than a small fix, open an issue before you start, so we can agree on it first.

## Making a change

The site is built with [Bloodpress](https://vsslog.dev/bloodpress/), and its theme is written in
[Blood](https://blood-lang.org/). The [theme's README](../blood/README.md) explains how to write a post, add a project and run the site on your own computer.

1. Fork the repository and make your change on a new branch.
2. Leave `blood/site/` alone. GitHub builds it.
3. Run the tests that fit your change:
   - The theme: `blood/bloodpress.sh test`.
   - The map or the sea: `blood/bloodpress.sh build`, then `npm ci && npm test`, in the main folder. Then undo the changes to
     `blood/site/` with `git restore blood/site && git clean -fd blood/site`.
4. Open a pull request. If the change is visible on the site, add screenshots.

Start commit messages and pull request titles with the type of change: `feat:`, `fix:`, `docs:`, `refactor:`, `test:` or
`chore:`. For example, `fix: show post covers again`.

## License

Your contribution is published under the repository's [MIT License](../LICENSE).

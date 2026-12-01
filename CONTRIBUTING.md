# Contributing

Thanks for helping. Bug reports, ideas and pull requests are welcome.

## Before you start

- For larger changes, please open an issue first so we can agree on the approach.
- Security issues do not go into public issues. See [SECURITY.md](SECURITY.md).

## Development

You need Node.js 22 or newer. In dry-run mode nothing is printed and no mail is sent.

```
cd backend
npm install
npm test          # all tests, including attack tests against the running server
npm run dev       # dry run on http://localhost:3000
```

More in the wiki under [Installation](https://github.com/containerguy/photobox/wiki/Installation).

## Conventions

- Code, comments, commit messages and documentation are in English.
- Texts shown in the web UI live in `frontend/i18n/<lang>.json`. Add every new key to all language files. English is the fallback.
- The API returns English error messages. The web UI translates them through the `server` section of each language file. Avoid apostrophes in server messages (write "does not" instead of "doesn't").
- Some internal values are German and stay German because they are stored in the database or are part of URLs, for example routes such as `/gast` or `/anmelden`, job states such as `wartet` and `fertig`, and design ids such as `klassisch`. Do not rename them.
- Every change needs tests. Run `npm test` in `backend/` before you open a pull request.

## Documentation and wiki

The wiki is maintained in this repository under `docs/wiki/`. A workflow copies it to the GitHub wiki after every merge to `main`, so please edit the files here, not in the wiki itself. Links between wiki pages use the page name without `.md`, for example `[Printers](Printers)`.

## License of contributions

Photobox is published under the [PolyForm Noncommercial License 1.0.0](LICENSE), and commercial licenses are offered separately (see [COMMERCIAL.md](COMMERCIAL.md)).

By submitting a contribution (code, documentation, translations or other material) you agree that:

1. you have the right to submit it, and
2. you grant the project owner a perpetual, worldwide, non-exclusive, royalty-free, irrevocable license to use, modify and distribute your contribution under the PolyForm Noncommercial License 1.0.0 **and** under any commercial license the project owner grants to others.

You keep the copyright of your contribution. Add a line `Signed-off-by: Your Name <you@example.org>` to your commits (`git commit -s`) to confirm this.

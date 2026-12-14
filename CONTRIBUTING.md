# Contributing to Panallel

Thank you for helping make Panallel better. Panallel grows with its community:
bug reports, ideas, documentation fixes and code are all welcome.

## Ways to help

- **Report a bug.** Open an issue with what you did, what you expected and what
  happened instead. Include your operating system, your terminal and the output
  of `panallel --version`.
- **Suggest an idea.** Open an issue and describe the problem you want solved.
- **Send a pull request.** Small fixes can go straight to a pull request. For
  bigger changes, open an issue first so we can agree on the approach before you
  spend time on it.

## Development setup

You need [Node.js](https://nodejs.org) 20.6 or newer.

```bash
git clone https://github.com/Anfractus/Panallel.git
cd Panallel
npm install
npm test        # builds every package and runs the tests
```

The tests run against local stand-ins and never call the real model APIs.
`npm start` opens the app; it is full-screen, so run it in a terminal window of
its own. The [README](README.md#development) explains how the packages fit
together and how to test with the real panallel-core.

## Guidelines

- **English everywhere:** code, comments, commands, interface text, error
  messages and documentation.
- **Never expose secrets.** API keys and sign-in tokens stay in the credentials
  file. They must never appear in logs, error messages or on screen, and the
  service never sends them to apps.
- **Test what you change.** Add or update tests, and make sure `npm test`
  passes. Tests must not call real APIs.
- **Keep pull requests focused:** one change per pull request, with a short
  description of what it does and why.

## Contributor License Agreement

Before we can merge your first pull request, you need to sign the
[Anfractus Contributor License Agreement](CLA.md). You will be asked to sign it
on your first pull request; it takes a minute and covers all your future
contributions to Anfractus projects.

You keep the copyright in your work. The agreement gives Anfractus the right to
use your contribution in its projects under any license: the project's open
source license, other open source licenses, or proprietary ones.

## Security

Please do not report security problems in public issues. Report them privately
through the repository's **Security** tab by choosing **Report a
vulnerability**.

## License

Panallel is licensed under the
[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only), except
`packages/protocol`, which is under the
[Apache License 2.0](packages/protocol/LICENSE). The Panallel name and logo are
covered by the [trademark policy](TRADEMARKS.md).

# Changelog

## [0.3.0](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.2.2...wilma-mcp-app-v0.3.0) (2026-12-20)


### Features

* remind the assistant to pass on the one-time update link while a copy's automatic updates are off ([b058e81](https://github.com/chenhunghan/wilma-mcp-app/commit/b058e81e75944e92b488ac679dece6da6ffaf3df))


### Bug Fixes

* **updater:** keep any branch name Git allows in the setup link ([62396da](https://github.com/chenhunghan/wilma-mcp-app/commit/62396da136f98f1ccea93ebc5a20ab0b8bcf26ad))

## [0.2.2](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.2.1...wilma-mcp-app-v0.2.2) (2026-12-20)


### Bug Fixes

* **muse:** name Muse's own connector fields so registration_url can't get the token address ([1a49fec](https://github.com/chenhunghan/wilma-mcp-app/commit/1a49feca68ef6061b3a62fa60b1143e1a4dfd47d))

## [0.2.1](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.2.0...wilma-mcp-app-v0.2.1) (2026-12-20)


### Bug Fixes

* **updater:** a release's wrangler.jsonc changes reach copies even when they clash with Cloudflare's edits ([0fe7da1](https://github.com/chenhunghan/wilma-mcp-app/commit/0fe7da1711a62d158f128bbd511281322c7ae570))

## [0.2.0](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.1.0...wilma-mcp-app-v0.2.0) (2026-12-20)


### Features

* list invitation time slots and book, cancel or decline them ([e2abf87](https://github.com/chenhunghan/wilma-mcp-app/commit/e2abf87c4087347aabe0cfe11a2264514e9c8b2a))
* shorter tool descriptions and answers ([aikarjal/wilmai#33](https://github.com/aikarjal/wilmai/pull/33), [#34](https://github.com/aikarjal/wilmai/pull/34)) ([d3a2de6](https://github.com/chenhunghan/wilma-mcp-app/commit/d3a2de6fefdfba58164552a763ced28bc0a10ad7))


### Bug Fixes

* a new PIN, Forget and Disconnect hold against requests in flight ([0f8e35f](https://github.com/chenhunghan/wilma-mcp-app/commit/0f8e35fbb48732e85adad3824fff9d2d78e68db8))
* close the gaps from the second security review ([0afb9d9](https://github.com/chenhunghan/wilma-mcp-app/commit/0afb9d9fee7bfb062a9715fc65fea252c221fce5))
* requests that arrive together can't double a sign-in or retry a refused password ([c262120](https://github.com/chenhunghan/wilma-mcp-app/commit/c2621204388a7c066b9b856f1055582d470ac0c4))
* shorter wilma_answer_invitation definition ([6360c56](https://github.com/chenhunghan/wilma-mcp-app/commit/6360c56dcf50b683e9a4d12e6ecf110e4dbbab5e))

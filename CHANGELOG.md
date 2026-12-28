# Changelog

## [0.9.3](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.9.2...wilma-mcp-app-v0.9.3) (2026-12-28)


### Bug Fixes

* call an application for leave done only when Wilma shows it saved ([#46](https://github.com/chenhunghan/wilma-mcp-app/issues/46)) ([d6c6246](https://github.com/chenhunghan/wilma-mcp-app/commit/d6c624635791508128e125397c6dc9939ae7185d))

## [0.9.2](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.9.1...wilma-mcp-app-v0.9.2) (2026-12-27)


### Bug Fixes

* mark the applications that still wait for a decision ([#44](https://github.com/chenhunghan/wilma-mcp-app/issues/44)) ([c54266f](https://github.com/chenhunghan/wilma-mcp-app/commit/c54266fb8230c12db133f548f7f347ed6abfd982))

## [0.9.1](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.9.0...wilma-mcp-app-v0.9.1) (2026-12-26)


### Bug Fixes

* know an application that waits for its decision ([#42](https://github.com/chenhunghan/wilma-mcp-app/issues/42)) ([f2cd398](https://github.com/chenhunghan/wilma-mcp-app/commit/f2cd3984e1ce9d27576098d8c0797c9b03b1a9f2))

## [0.9.0](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.8.0...wilma-mcp-app-v0.9.0) (2026-12-26)


### Features

* apply for leave ([#39](https://github.com/chenhunghan/wilma-mcp-app/issues/39)) ([e307087](https://github.com/chenhunghan/wilma-mcp-app/commit/e307087a5d4290f29430fe5002d851b4ced8c344))

## [0.8.0](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.7.2...wilma-mcp-app-v0.8.0) (2026-12-26)


### Features

* read applications and decisions, and what the leave form asks ([#37](https://github.com/chenhunghan/wilma-mcp-app/issues/37)) ([361f5a2](https://github.com/chenhunghan/wilma-mcp-app/commit/361f5a2e6a1def5a068091b9747ccbd2fae7e560))

## [0.7.2](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.7.1...wilma-mcp-app-v0.7.2) (2026-12-26)


### Bug Fixes

* **muse:** leave the list of tools to the server ([#35](https://github.com/chenhunghan/wilma-mcp-app/issues/35)) ([6401ed9](https://github.com/chenhunghan/wilma-mcp-app/commit/6401ed9d73b0481004208208a5cd8fc126de2aad))

## [0.7.1](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.7.0...wilma-mcp-app-v0.7.1) (2026-12-25)


### Bug Fixes

* don't say "try again" about something that may have been sent ([62544cd](https://github.com/chenhunghan/wilma-mcp-app/commit/62544cd7eae09719befcaeb96c5da682260b4990))
* end unused sign-in links when a login is saved, so an old one can't replace it without the PIN ([62544cd](https://github.com/chenhunghan/wilma-mcp-app/commit/62544cd7eae09719befcaeb96c5da682260b4990))
* give up a file on another site after a minute without progress ([62544cd](https://github.com/chenhunghan/wilma-mcp-app/commit/62544cd7eae09719befcaeb96c5da682260b4990))
* keep pages working on Cloudflare when a tab is closed while the encryption key loads ([62544cd](https://github.com/chenhunghan/wilma-mcp-app/commit/62544cd7eae09719befcaeb96c5da682260b4990))
* keep the Wilma login after an unclear answer to the two-step code or a 429, and wait 10 minutes before the next login ([62544cd](https://github.com/chenhunghan/wilma-mcp-app/commit/62544cd7eae09719befcaeb96c5da682260b4990))
* say that a message may have been sent when Wilma ended the session right after taking it ([62544cd](https://github.com/chenhunghan/wilma-mcp-app/commit/62544cd7eae09719befcaeb96c5da682260b4990))
* say that the calendar lists exams from today on ([62544cd](https://github.com/chenhunghan/wilma-mcp-app/commit/62544cd7eae09719befcaeb96c5da682260b4990))
* wait 30 seconds before the next login when Wilma was away during one ([62544cd](https://github.com/chenhunghan/wilma-mcp-app/commit/62544cd7eae09719befcaeb96c5da682260b4990))

## [0.7.0](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.6.0...wilma-mcp-app-v0.7.0) (2026-12-25)


### Features

* assistants may use this in routines, and are told to be proactive ([#32](https://github.com/chenhunghan/wilma-mcp-app/issues/32)) ([89f62df](https://github.com/chenhunghan/wilma-mcp-app/commit/89f62dffb19c65a48c5e37dbd3974c14737a1f38))


### Bug Fixes

* after a switch to another Wilma account, never go on as the old one ([4141e4e](https://github.com/chenhunghan/wilma-mcp-app/commit/4141e4e06481352006b556a2564fc0868f8a5920))
* keep answering after a tool call is given up while Wilma logs in ([4141e4e](https://github.com/chenhunghan/wilma-mcp-app/commit/4141e4e06481352006b556a2564fc0868f8a5920))
* let no more than 10 logins to Wilma through in any 15 minutes ([4141e4e](https://github.com/chenhunghan/wilma-mcp-app/commit/4141e4e06481352006b556a2564fc0868f8a5920))
* say whose printout or attachment it is ([4141e4e](https://github.com/chenhunghan/wilma-mcp-app/commit/4141e4e06481352006b556a2564fc0868f8a5920))
* send nothing to a school once the assistant has given the call up ([4141e4e](https://github.com/chenhunghan/wilma-mcp-app/commit/4141e4e06481352006b556a2564fc0868f8a5920))
* stay logged in to Wilma, and stop giving up a saved login that is right ([#30](https://github.com/chenhunghan/wilma-mcp-app/issues/30)) ([4141e4e](https://github.com/chenhunghan/wilma-mcp-app/commit/4141e4e06481352006b556a2564fc0868f8a5920))
* wait for a two-step code only once in a tool call, also when Wilma is slow ([4141e4e](https://github.com/chenhunghan/wilma-mcp-app/commit/4141e4e06481352006b556a2564fc0868f8a5920))
* work again right after the encryption key couldn't be loaded once ([4141e4e](https://github.com/chenhunghan/wilma-mcp-app/commit/4141e4e06481352006b556a2564fc0868f8a5920))

## [0.6.0](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.5.1...wilma-mcp-app-v0.6.0) (2026-12-23)


### Features

* show at once that a pressed button's answer is on its way ([#27](https://github.com/chenhunghan/wilma-mcp-app/issues/27)) ([f389b42](https://github.com/chenhunghan/wilma-mcp-app/commit/f389b4208f316064aac79144385266fab05002d2))


### Bug Fixes

* answer at once when an assistant is disconnected ([#29](https://github.com/chenhunghan/wilma-mcp-app/issues/29)) ([481927a](https://github.com/chenhunghan/wilma-mcp-app/commit/481927a5200153de05aef8c01377880eb9df7a9d))
* tell Muse that the token address is also for refreshing access ([f389b42](https://github.com/chenhunghan/wilma-mcp-app/commit/f389b4208f316064aac79144385266fab05002d2))

## [0.5.1](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.5.0...wilma-mcp-app-v0.5.1) (2026-12-23)


### Documentation

* make the project easier to find, and list releases in the MCP registry ([#24](https://github.com/chenhunghan/wilma-mcp-app/issues/24)) ([f16497e](https://github.com/chenhunghan/wilma-mcp-app/commit/f16497e5730fa588b96ba62d47bdc53efe013aca))

## [0.5.0](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.4.1...wilma-mcp-app-v0.5.0) (2026-12-23)


### Features

* pages that ask one thing at a time ([#22](https://github.com/chenhunghan/wilma-mcp-app/issues/22)) ([bd6546c](https://github.com/chenhunghan/wilma-mcp-app/commit/bd6546cbc626d325a46ad015c613f6b0c56248c1))
* run on your own computer with npx -y wilma-mcp-app ([#21](https://github.com/chenhunghan/wilma-mcp-app/issues/21)) ([5e716dc](https://github.com/chenhunghan/wilma-mcp-app/commit/5e716dceabe5f8032262b40c7148f6711889e799))

## [0.4.1](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.4.0...wilma-mcp-app-v0.4.1) (2026-12-23)


### Bug Fixes

* keep double clicks and slow answers from breaking a sign-in ([#20](https://github.com/chenhunghan/wilma-mcp-app/issues/20)) ([f478cbe](https://github.com/chenhunghan/wilma-mcp-app/commit/f478cbed95f2c0e0d43096c3389efe89d32356aa))
* move plain HTTP to HTTPS, and check for updates daily ([#17](https://github.com/chenhunghan/wilma-mcp-app/issues/17)) ([1c792c3](https://github.com/chenhunghan/wilma-mcp-app/commit/1c792c3e8cfc503db08773facd485737ca38d5bb))

## [0.4.0](https://github.com/chenhunghan/wilma-mcp-app/compare/wilma-mcp-app-v0.3.0...wilma-mcp-app-v0.4.0) (2026-12-20)


### Features

* a school calendar from Wilma's own dates ([96dab0a](https://github.com/chenhunghan/wilma-mcp-app/commit/96dab0a8fba610f8f5a297dce6e71dcc9cc2feee))
* answer messages and write new ones with Wilma's own forms ([3dfa56d](https://github.com/chenhunghan/wilma-mcp-app/commit/3dfa56d06062dc53794a91743c7607fe4d87e8c6))
* report a child's absence through Wilma's own form ([a6024aa](https://github.com/chenhunghan/wilma-mcp-app/commit/a6024aa0782f5c9d619de219afd4cdfbee8f61f9))


### Bug Fixes

* exact course codes first, the range's last week known, no invitation dropped ([23f9b15](https://github.com/chenhunghan/wilma-mcp-app/commit/23f9b15f5a432b2de281e94adeb686d5082f7418))
* find a recipient by any name Wilma lists it under ([749677b](https://github.com/chenhunghan/wilma-mcp-app/commit/749677b12181d1458612668c7221802c8e384e93))
* keep the invitation action's type inside the send ([daf198f](https://github.com/chenhunghan/wilma-mcp-app/commit/daf198f778a2e48ca8772efedeae70837e88882b))
* know the child's own teachers without the 'all own teachers' recipient ([5fefae1](https://github.com/chenhunghan/wilma-mcp-app/commit/5fefae192845ca16938287778ba2c6f2d2842cf9))
* list only the child's own groups by default ([a0aa9e1](https://github.com/chenhunghan/wilma-mcp-app/commit/a0aa9e164ba38a1dc926819867c279dfd55f0355))
* never invite a second message or answer after a failed confirmation ([04acc73](https://github.com/chenhunghan/wilma-mcp-app/commit/04acc73cad252ce3fb569c1229cdf70346543750))
* never invite a second send when a send fails after posting ([2bf3d9d](https://github.com/chenhunghan/wilma-mcp-app/commit/2bf3d9d6b0d67a0443036cdac7e08902e27e48e3))
* place exams by course and keep invitations the calendar can't place ([65c405a](https://github.com/chenhunghan/wilma-mcp-app/commit/65c405af89ab04141f3085ce3f1277e3b0483c2b))
* record a login Wilma refused while confirming a send ([bf88774](https://github.com/chenhunghan/wilma-mcp-app/commit/bf88774bf9f6c09526f6b83677cc686a2fd10470))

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

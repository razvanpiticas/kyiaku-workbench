# Third-Party Notices

Workbench is licensed under the Apache License 2.0 (see `LICENSE`). This repository also holds work of others, listed here with the terms it comes under. The Apache License 2.0 does not cover it.

## Fonts

The app ships these fonts in `apps/desktop/src/renderer/fonts/`. Their licenses are in `packaging/resources/licenses/` and are installed beside every packaged Workbench.

| Font | Files | Copyright | License |
| --- | --- | --- | --- |
| Barlow Semi Condensed | `barlow-semi-condensed-500.woff2`, `barlow-semi-condensed-600.woff2` | Copyright 2017 The Barlow Project Authors (https://github.com/jpt/barlow) | SIL Open Font License 1.1, `packaging/resources/licenses/barlow-semi-condensed-OFL.txt` |
| JetBrains Mono | `jetbrains-mono-400.woff2`, `jetbrains-mono-500.woff2` | Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono) | SIL Open Font License 1.1, `packaging/resources/licenses/jetbrains-mono-OFL.txt` |

## The approved mock

`.impeccable/mocks/approved/workbench/index.html` is one built page. It bundles the fonts and libraries below; their own license comments stay in the page.

| Work | Version | Copyright | License |
| --- | --- | --- | --- |
| Barlow Semi Condensed | 500 and 600 | Copyright 2017 The Barlow Project Authors | SIL Open Font License 1.1 |
| JetBrains Mono | 400 and 500 | Copyright 2020 The JetBrains Mono Project Authors | SIL Open Font License 1.1 |
| Geist (`@fontsource-variable/geist`) | 5.3.1 | Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font) | SIL Open Font License 1.1 |
| React, React DOM | 19.3.1 | Copyright (c) Meta Platforms, Inc. and affiliates | MIT |
| scheduler | 0.28.0 | Copyright (c) Meta Platforms, Inc. and affiliates | MIT |
| Lucide icons (`lucide-react`) | 0.545.0 and 1.56.0 | Copyright (c) Lucide Contributors; the portions from Feather Copyright (c) Cole Bemis | ISC; the Feather portions MIT |
| Tailwind CSS | 4.3.5 | Copyright (c) Tailwind Labs, Inc. | MIT |

The SIL Open Font License 1.1 is in `packaging/resources/licenses/`. The MIT and ISC licenses read:

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

```text
ISC License

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted,
provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

## Publisher files kept as test data

`tests/fixtures/publishers/` holds files exactly as their publishers served them, so the tests can check Workbench against what the publishers really send. They are kept byte for byte (`.gitattributes` marks them `-text`), are not part of Workbench, and remain their publishers' work under the publishers' own terms.

| File | Publisher |
| --- | --- |
| `claude-code-2.1.352-manifest.json`, `claude-code-2.1.352-manifest.json.sig` | Anthropic, PBC |
| `codex-0.179.0-install.sh`, `codex-0.179.0-release.json` | OpenAI |
| `treg-protected-resource.json` | Treg |

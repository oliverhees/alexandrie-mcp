# Third-party notices

## Alexandrie

`src/markdown/` contains the Markdown compiler of
[Alexandrie](https://github.com/Smaug6739/Alexandrie) (`frontend/app/helpers/markdown/`),
vendored with minimal changes (ESM import paths, a type cast) so that documents written
by AI agents are rendered exactly like documents written in the Alexandrie editor.

```
MIT License

Copyright (c) 2021 Alexandrie

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Runtime dependencies (installed via npm, see their own licenses):
`@modelcontextprotocol/sdk` (MIT), `zod` (MIT), `markdown-it` and plugins (MIT),
`katex` (MIT), `highlight.js` (BSD-3-Clause).

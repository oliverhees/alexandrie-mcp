/*
 * Vendored from Alexandrie (https://github.com/Smaug6739/Alexandrie),
 * frontend/app/helpers/markdown/underline.ts – MIT License, Copyright (c) 2021 Alexandrie.
 * Kept as close to upstream as possible so documents written by agents render
 * exactly like documents written in the Alexandrie editor. See THIRD_PARTY_NOTICES.md.
 */
import type { MarkdownIt, MarkdownItOptions, Renderer, Token } from 'markdown-it';

export default function markdownItUnderline(md: MarkdownIt) {
  function renderEm(tokens: Token[], idx: number, opts: Required<MarkdownItOptions>, _: unknown, slf: Renderer) {
    const token = tokens[idx];
    if (token?.markup === '__') {
      token.tag = 'u';
    }
    return slf.renderToken(tokens, idx, opts);
  }

  md.renderer.rules.strong_open = renderEm;
  md.renderer.rules.strong_close = renderEm;
}

/*
 * Vendored from Alexandrie (https://github.com/Smaug6739/Alexandrie),
 * frontend/app/helpers/markdown/anchor.ts – MIT License, Copyright (c) 2021 Alexandrie.
 * Kept as close to upstream as possible so documents written by agents render
 * exactly like documents written in the Alexandrie editor. See THIRD_PARTY_NOTICES.md.
 */
import type { MarkdownIt } from 'markdown-it';
import anchor from 'markdown-it-anchor';

export const anchorPlugin = (md: MarkdownIt) => {
  md.use(anchor, {
    level: [1, 2, 3, 4, 5, 6],
    permalink: anchor.permalink.ariaHidden({
      class: 'header-anchor',
      symbol: '#',
      space: true,
      placement: 'before',
    }),
  });
};

/*
 * Vendored from Alexandrie (https://github.com/Smaug6739/Alexandrie),
 * frontend/app/helpers/markdown/index.ts – MIT License, Copyright (c) 2021 Alexandrie.
 * Kept as close to upstream as possible so documents written by agents render
 * exactly like documents written in the Alexandrie editor. See THIRD_PARTY_NOTICES.md.
 */
import MarkdownIt from 'markdown-it';
import { containerPlugin } from './container.js';
import { anchorPlugin } from './anchor.js';
import { containerSvg } from './containers-svg.js';
import { copyCodePlugin } from './code-block.js';
import { advancedBlocks } from './cards.js';
import { mermaidPlugin } from './mermaid.js';
import underline from './underline.js';
import highlight from 'markdown-it-highlightjs';
// @ts-expect-error no types provided
import mark from 'markdown-it-mark';
import colorPlugin from './colors.js';
import { subscriptPlugin, superscriptPlugin, footNotePlugin, html5MediaPlugin, svgObjectPlugin } from './other.js';
import { markdownItCheckbox } from './checkbox.js';
import { markdownItKatexPlugin } from './katex.js';
import { sourceMapPlugin } from './source-map.js';
import { internalLinkPlugin } from './internal-links.js';
import { tooltipPlugin } from './tooltip.js';
import { counterPlugin } from './counters.js';
import { full as emojiPlugin } from 'markdown-it-emoji';

const md = new MarkdownIt({ html: true, linkify: true });
md.use(containerPlugin);
md.use(anchorPlugin);
md.use(containerSvg);
md.use(advancedBlocks);
md.use(mermaidPlugin);
md.use(copyCodePlugin);
md.use(underline);
md.use(mark);
md.use(markdownItKatexPlugin);
// The package ships CJS typings for markdown-it that differ nominally from the ESM ones.
md.use(highlight as unknown as (md: InstanceType<typeof MarkdownIt>) => void);
md.use(markdownItCheckbox);
md.use(subscriptPlugin);
md.use(superscriptPlugin);
md.use(footNotePlugin);
md.use(colorPlugin, {
  enableBracketSyntax: true, // also parse [text]{color=value}
  allowHex: true, // allow #rgb and #rrggbb
});
md.use(tooltipPlugin);
md.use(counterPlugin);
md.use(emojiPlugin);
md.use(html5MediaPlugin);
md.use(svgObjectPlugin);
md.use(internalLinkPlugin);
md.use(sourceMapPlugin);

export { INTERNAL_LINK_REGEX } from './internal-links.js';

/**
 * Compile Alexandrie-flavoured Markdown into the HTML stored as `content_compiled`.
 * The backend additionally sanitizes this HTML with bluemonday before persisting it.
 */
export function compileMarkdown(str: string = '', resolveNode?: (id: string) => string | undefined): string {
  // Replace &lt; &gt; &amp; to < > & (to avoid markdown-it escape)
  str = str.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return md.render(str, {
    html: true,
    resolveNode,
  });
}

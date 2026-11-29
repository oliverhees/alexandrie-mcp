/*
 * Vendored from Alexandrie (https://github.com/Smaug6739/Alexandrie),
 * frontend/app/helpers/markdown/checkbox.ts – MIT License, Copyright (c) 2021 Alexandrie.
 * Kept as close to upstream as possible so documents written by agents render
 * exactly like documents written in the Alexandrie editor. See THIRD_PARTY_NOTICES.md.
 */
import type { MarkdownIt, StateCore } from 'markdown-it';

function markdownItCheckbox(md: MarkdownIt) {
  // Add a core rule to process checkboxes
  md.core.ruler.after('inline', 'checkbox', (state: StateCore) => {
    let checkboxIdCounter = 0;
    // Iterate through all tokens in the state
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i];
      if (!token) continue;
      // Check if the token is an inline token and contains checkboxes
      if (token.type === 'inline' && token.content.match(/^\[([ xX])\]/)) {
        const match = token.content.match(/^\[([ xX])\]\s*(.*)/);

        if (match) {
          const isChecked = match[1]?.toLowerCase() === 'x';
          const label = match[2];

          // Inject HTML tokens for rendering checkboxes
          const checkboxToken = new state.Token('html_inline', '', 0);
          checkboxToken.content = `
            <label class="checkbox-container">
              <input type="checkbox" ${isChecked ? 'checked' : ''} data-checkbox-index="${checkboxIdCounter++}">
              <span>${label}</span>
            </label>
          `;

          token.children = [checkboxToken]; // Replace children with the new HTML content
          token.content = ''; // Clear the text content to avoid duplicate rendering
        }
      }
    }
  });
}

export { markdownItCheckbox };

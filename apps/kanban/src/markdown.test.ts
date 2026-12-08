import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown.js';

describe('renderMarkdown', () => {
  it('renders headings, nested lists, tables and typed bullets', () => {
    const html = renderMarkdown('## Goal\n\n- one\n  - two\n\n| a |\n|---|\n| b |\n\n    • three');
    expect(html).toContain('<h2>Goal</h2>');
    expect(html.match(/<ul>/g)).toHaveLength(3);
    expect(html).toContain('<table>');
    expect(html).toContain('<li>three</li>');
  });
  it('does not emit raw HTML, script links or images', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) ![y](https://example.com/y.png)');
    expect(html).not.toMatch(/<img|href="javascript/);
  });
});

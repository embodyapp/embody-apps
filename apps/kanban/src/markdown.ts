import MarkdownIt from 'markdown-it';

// Raw HTML stays escaped, and images are off because the app's CSP blocks them.
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true }).disable('image');

export function renderMarkdown(text: string) {
  // Descriptions pasted from other tools often use "•" for bullets.
  return markdown.render(text.replace(/^[ \t]*•[ \t]*/gm, '- '));
}

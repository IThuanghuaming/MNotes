import MarkdownIt from "markdown-it";

export const markdown = new MarkdownIt({ html: false, linkify: true }).disable(["image"]);

markdown.renderer.rules.link_open = (tokens, index, options, _environment, renderer) => {
  tokens[index].attrSet("target", "_blank");
  tokens[index].attrSet("rel", "noopener noreferrer");
  return renderer.renderToken(tokens, index, options);
};

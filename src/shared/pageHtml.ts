const ATTRIBUTE_ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  '"': "&quot;",
  "<": "&lt;",
  ">": "&gt;"
};

/** Text that can sit between double quotes in an attribute without ending or breaking it. */
export function escapeAttribute(value: string): string {
  return value.replaceAll(/[&"<>]/g, (character) => ATTRIBUTE_ENTITIES[character] ?? character);
}

const lines = (html: string[]) => html.join("\n    ");

/**
 * The page that loads the graph. `root` are attributes of the root element, which carries the few
 * strings the page shows before its localized strings arrive over RPC. `head` and `scripts` are
 * HTML, a line each.
 */
export function pageHtml({
  title,
  root,
  head,
  scripts
}: {
  title: string;
  root: Readonly<Record<string, string>>;
  head: string[];
  scripts: string[];
}): string {
  const attributes = Object.entries(root)
    .map(([name, value]) => `${name}="${escapeAttribute(value)}"`)
    .join(" ");
  return `<!DOCTYPE html>
<html ${attributes}>
  <head>
    <meta charset="UTF-8">
    ${lines(head)}
    <title>${title}</title>
  </head>
  <body>
    <div id="app"></div>
    ${lines(scripts)}
  </body>
</html>
`;
}

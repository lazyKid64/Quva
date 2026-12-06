import { defineConfig, defineDocs } from "fumadocs-mdx/config";

export const docs = defineDocs({ dir: "content/docs" });

interface Node {
  type: string;
  tagName?: string;
  value?: string;
  children?: Node[];
  properties?: Record<string, unknown>;
}

/** Pages whose `##` sections open and close: the question shows, and its answer opens on click. */
const COLLAPSIBLE = ["reference/faq.mdx"];

/**
 * Wraps each `##` section of a page (and any intro before the first one) in a glass card: `section.docs-glass`.
 * On a COLLAPSIBLE page each section is a `details.docs-glass` card instead, with its heading as the summary.
 */
function rehypeGlassSections() {
  return (tree: Node, file: { path?: string }) => {
    const path = (file.path ?? "").replaceAll("\\", "/");
    const collapsible = COLLAPSIBLE.some((page) => path.endsWith(`/${page}`));
    const out: Node[] = [];
    let card: Node | null = null;
    for (const node of tree.children ?? []) {
      // MDX imports and exports must stay at the top level.
      if (node.type === "mdxjsEsm") {
        out.push(node);
        continue;
      }
      if (node.type === "element" && node.tagName === "h2") {
        card = null;
        if (collapsible) {
          card = { type: "element", tagName: "details", properties: { className: ["docs-glass"] }, children: [] };
          card.children!.push({ type: "element", tagName: "summary", children: [node] });
          out.push(card);
          continue;
        }
      }
      if (!card) {
        if (node.type === "text" && !node.value?.trim()) continue;
        card = { type: "element", tagName: "section", properties: { className: ["docs-glass"] }, children: [] };
        out.push(card);
      }
      card.children!.push(node);
    }
    tree.children = out;
  };
}

export default defineConfig({
  mdxOptions: { rehypePlugins: (plugins) => [...plugins, rehypeGlassSections] },
});

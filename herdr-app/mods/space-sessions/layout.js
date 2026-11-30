// vendored from dotfiles:herdr-app/lib/layout.js
// Find the first block with this ID in the layout tree.
export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

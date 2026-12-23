import type { ReactNode } from "react";
import { inline } from "@/components/Layout";

const MARKDOWN_BOLD = /\*\*([^*]+)\*\*/g;

/**
 * Copy emphasis for frozen copy: a string's `**bold**` spans render as <strong>,
 * never as raw asterisks. Markdown links stay live through the layout's inline();
 * anything that is not a string passes through untouched.
 */
export function inlineRich(node: ReactNode): ReactNode {
  if (typeof node !== "string" || !node.includes("**")) return inline(node);
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of node.matchAll(MARKDOWN_BOLD)) {
    if (match.index > last) parts.push(inline(node.slice(last, match.index)));
    parts.push(<strong key={`bold-${match.index}`}>{inline(match[1])}</strong>);
    last = match.index + match[0].length;
  }
  if (last < node.length) parts.push(inline(node.slice(last)));
  return parts;
}

/** A string as prose paragraphs (one per blank-line block) with emphasis and links rendered. */
export function paragraphs(node: ReactNode): ReactNode {
  if (typeof node !== "string") return node;
  return (
    <>
      {node
        .split(/\n{2,}/)
        .filter((text) => text.trim())
        .map((text, index) => (
          <p key={index}>{inlineRich(text)}</p>
        ))}
    </>
  );
}

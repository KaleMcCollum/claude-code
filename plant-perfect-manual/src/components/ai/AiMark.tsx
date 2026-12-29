/**
 * The one mark for anything the AI made or did: the plain letters "AI" in a
 * thin box. No icon, no colour of its own.
 */
export function AiMark({ title }: { title?: string }) {
  return (
    <span className="ai-mark" title={title}>
      AI
    </span>
  );
}

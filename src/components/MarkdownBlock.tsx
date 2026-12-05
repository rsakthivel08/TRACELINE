import type { ReactNode } from 'react';

/**
 * Deliberately tiny, linear Markdown subset for model output. It parses into
 * React nodes only (never `dangerouslySetInnerHTML`) and renders anything it does
 * not understand as plain text, so pasted or generated content cannot inject HTML.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIndex = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      nodes.push(
        <strong key={`${keyPrefix}-b${tokenIndex}`} className="font-semibold">
          {token.slice(2, -2)}
        </strong>
      );
    } else {
      nodes.push(
        <code
          key={`${keyPrefix}-c${tokenIndex}`}
          className="px-1 py-0.5 rounded bg-slate-100 font-mono text-[11px]"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIndex = match.index + token.length;
    tokenIndex++;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

export function MarkdownBlock({ markdown }: { markdown: string }) {
  const blocks: ReactNode[] = [];
  const lines = markdown.split(/\r?\n/);
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    const fence = line.match(/^```[A-Za-z0-9_-]*\s*$/);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        code.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre
          key={key++}
          className="bg-slate-900 text-slate-100 rounded-md p-3 overflow-auto pane-scroll font-mono text-[11px] whitespace-pre"
        >
          <code>{code.join('\n')}</code>
        </pre>
      );
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const headingClass =
        level === 1
          ? 'text-sm font-semibold text-slate-900'
          : level === 2
            ? 'text-xs font-semibold text-slate-900'
            : 'text-xs font-medium text-slate-800';
      blocks.push(
        <p key={key++} className={headingClass}>
          {renderInline(heading[2], `h${key}`)}
        </p>
      );
      i++;
      continue;
    }

    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    const isBullet = /^\s*[-*]\s+/.test(line);
    const isNumbered = /^\s*\d+\.\s+/.test(line);
    if (isBullet || isNumbered) {
      const itemPattern = isBullet ? /^\s*[-*]\s+/ : /^\s*\d+\.\s+/;
      const items: string[] = [];
      while (i < lines.length && itemPattern.test(lines[i])) {
        items.push(lines[i].replace(itemPattern, ''));
        i++;
      }
      const itemNodes = items.map((item, index) => (
        <li key={index}>{renderInline(item, `li${key}-${index}`)}</li>
      ));
      blocks.push(
        isBullet ? (
          <ul key={key++} className="list-disc pl-5 space-y-0.5">
            {itemNodes}
          </ul>
        ) : (
          <ol key={key++} className="list-decimal pl-5 space-y-0.5">
            {itemNodes}
          </ol>
        )
      );
      continue;
    }

    const paragraph: string[] = [line];
    i++;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^```/.test(lines[i]) &&
      !/^#{1,3}\s/.test(lines[i]) &&
      !/^\s*([-*]|\d+\.)\s+/.test(lines[i])
    ) {
      paragraph.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={key++} className="whitespace-pre-wrap">
        {renderInline(paragraph.join('\n'), `p${key}`)}
      </p>
    );
  }

  return <div className="space-y-2 text-xs leading-relaxed text-slate-800">{blocks}</div>;
}

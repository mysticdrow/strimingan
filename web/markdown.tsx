import type { ReactNode } from 'react';
import { openTitle } from './parts.tsx';
import { linkedTitle } from '../shared/types.ts';

const INLINE = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)|`([^`]+)`/g;

/** The small part of Markdown that the assistant uses, built as elements so no HTML is ever injected. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, label, href, bold, italic, code] = match;
    out.push(text.slice(last, match.index));
    last = match.index + whole.length;
    const key = match.index;
    const id = href && linkedTitle(href);
    if (id) {
      out.push(<button key={key} className="title-link" onClick={() => openTitle(id)}>{label}</button>);
    } else if (href && /^https?:\/\//.test(href)) out.push(<a key={key} href={href} target="_blank" rel="noreferrer">{inline(label!)}</a>);
    else if (href) out.push(label);
    else if (bold) out.push(<strong key={key}>{inline(bold)}</strong>);
    else if (italic) out.push(<em key={key}>{inline(italic)}</em>);
    else out.push(<code key={key}>{code}</code>);
  }
  out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let items: string[] = [];
  let ordered = false;
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push(<p key={blocks.length}>{paragraph.flatMap((line, i) => [i > 0 && <br key={`b${i}`} />, <span key={i}>{inline(line)}</span>])}</p>);
    if (items.length) {
      const children = items.map((item, i) => <li key={i}>{inline(item)}</li>);
      blocks.push(ordered ? <ol key={blocks.length}>{children}</ol> : <ul key={blocks.length}>{children}</ul>);
    }
    paragraph = [];
    items = [];
  };
  for (const line of text.split('\n')) {
    const item = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line);
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (item) {
      const isOrdered = item[1] !== undefined;
      if (paragraph.length || (items.length && isOrdered !== ordered)) flush();
      ordered = isOrdered;
      items.push(item[2]!);
    } else if (heading) {
      flush();
      blocks.push(<p key={blocks.length}><strong>{inline(heading[1]!)}</strong></p>);
    } else if (!line.trim()) flush();
    else if (items.length && /^\s{2,}/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
    else {
      if (items.length) flush();
      paragraph.push(line);
    }
  }
  flush();
  return <div className="markdown">{blocks}</div>;
}

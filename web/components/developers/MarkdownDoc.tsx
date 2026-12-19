import type { MdBlock, MdInline } from '@/lib/api/markdown';

function Inl({ parts }: { parts: MdInline[] }) {
  return (
    <>
      {parts.map((p, i) => (p.t === 'code' ? <code key={i}>{p.v}</code> : p.t === 'bold' ? <b key={i}>{p.v}</b> : <span key={i}>{p.v}</span>))}
    </>
  );
}

/** lib/api/markdown.ts bloklarini chizadi (matn React tomonidan ekranlanadi — HTML kiritilmaydi) */
export default function MarkdownDoc({ blocks }: { blocks: MdBlock[] }) {
  return (
    <div className="dv-doc">
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'h':
            return b.level === 2 ? <h2 key={i} id={b.id}>{b.text}</h2> : b.level === 3 ? <h3 key={i} id={b.id}>{b.text}</h3> : null;
          case 'p':
            return <p key={i}><Inl parts={b.inl} /></p>;
          case 'ul':
            return <ul key={i}>{b.items.map((it, j) => <li key={j}><Inl parts={it} /></li>)}</ul>;
          case 'ol':
            return <ol key={i}>{b.items.map((it, j) => <li key={j}><Inl parts={it} /></li>)}</ol>;
          case 'code':
            return <pre key={i}><code>{b.text}</code></pre>;
          case 'table':
            return (
              <div key={i} className="dv-table">
                <table>
                  <thead><tr>{b.head.map((c, j) => <th key={j}><Inl parts={c} /></th>)}</tr></thead>
                  <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}><Inl parts={c} /></td>)}</tr>)}</tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}

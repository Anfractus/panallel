// Replies as formatted text. Raw HTML in a reply is never rendered, and
// pictures are not loaded: a reply could point at any server. Math is drawn
// by KaTeX, which builds its own elements and runs nothing from the reply.
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import katex from 'katex';
import 'katex/contrib/copy-tex';
import { markMath, mathOf, type MathSpan } from '@diptych/client/chat/math.js';
import { api } from './api.js';

function open(e: React.MouseEvent, href: string | undefined): void {
  e.preventDefault();
  if (href) api.openLink(href);
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="code">
      <button
        type="button"
        className="copy"
        onClick={() => {
          api.copy(ref.current?.innerText ?? '');
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

/** A formula; one that cannot be read shows its TeX in red. */
function Tex({ tex, display }: MathSpan) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    try {
      katex.render(tex, el, {
        displayMode: display,
        throwOnError: false,
        errorColor: 'var(--err)',
        // No links, classes or styles from the reply, and no formula that
        // grows without end.
        trust: false,
        strict: 'ignore',
        maxSize: 40,
        maxExpand: 1000,
      });
    } catch {
      el.textContent = tex;
    }
  }, [tex, display]);
  return <span ref={ref} className={display ? 'math math-display' : 'math'} />;
}

const components: Components = {
  a: ({ href, children }) => (
    <a href={href} title={href} onClick={(e) => open(e, href)}>
      {children}
    </a>
  ),
  img: ({ src, alt }) =>
    typeof src === 'string' ? (
      <a href={src} title={src} onClick={(e) => open(e, src)}>
        {alt || src}
      </a>
    ) : null,
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  code: ({ className, children }) => {
    const math = typeof children === 'string' ? mathOf(children) : undefined;
    return math ? <Tex {...math} /> : <code className={className}>{children}</code>;
  },
};

export function Markdown({ text }: { text: string }) {
  const marked = useMemo(() => markMath(text), [text]);
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {marked}
      </ReactMarkdown>
    </div>
  );
}

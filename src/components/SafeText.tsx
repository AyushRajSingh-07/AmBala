import React from 'react';

interface SafeTextProps {
  text: string;
}

function renderInline(line: string, keyPrefix: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|https?:\/\/[^\s)<>]+)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      tokens.push(<strong key={`${keyPrefix}-b-${idx++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(<code key={`${keyPrefix}-c-${idx++}`}>{token.slice(1, -1)}</code>);
    } else if (/^https?:\/\//i.test(token)) {
      tokens.push(
        <button
          key={`${keyPrefix}-u-${idx++}`}
          type="button"
          className="safe-link"
          onClick={() => window.ambala.openExternalUrl(token)}
          title={`Open ${token} in default browser`}
        >
          {token}
        </button>,
      );
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < line.length) {
    tokens.push(line.slice(lastIndex));
  }
  return tokens;
}

/**
 * Renders assistant text safely without dangerouslySetInnerHTML so untrusted
 * content returned from websites or files can never execute HTML or scripts.
 */
export const SafeText: React.FC<SafeTextProps> = ({ text }) => {
  const parts = text.split(/(```[\s\S]*?```)/g);
  return (
    <div className="safe-text">
      {parts.map((part, i) => {
        if (part.startsWith('```') && part.endsWith('```')) {
          const inner = part.slice(3, -3).replace(/^[a-z0-9_-]+\n/i, '');
          return (
            <pre key={`code-${i}`}>
              <code>{inner}</code>
            </pre>
          );
        }
        const paragraphs = part.split(/\n{2,}/).filter((p) => p.length > 0);
        return paragraphs.map((p, j) => {
          const lines = p.split('\n');
          return (
            <p key={`p-${i}-${j}`}>
              {lines.map((line, k) => (
                <React.Fragment key={`l-${i}-${j}-${k}`}>
                  {renderInline(line, `${i}-${j}-${k}`)}
                  {k < lines.length - 1 ? <br /> : null}
                </React.Fragment>
              ))}
            </p>
          );
        });
      })}
    </div>
  );
};

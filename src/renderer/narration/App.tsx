import React, { useEffect, useState } from 'react';
import { getNarrationApi } from '../shared/ipc-bridge';

interface Caption {
  text: string;
  verbatim: boolean;
  id: number;
}

const FADE_MS = 300;

export function App() {
  const [current, setCurrent] = useState<Caption | null>(null);
  const [previous, setPrevious] = useState<Caption | null>(null);

  useEffect(() => {
    let counter = 0;
    const api = getNarrationApi();
    return api.onNarrate((text, verbatim) => {
      counter += 1;
      const next: Caption = { text, verbatim, id: counter };
      setCurrent(prev => {
        setPrevious(prev);
        window.setTimeout(() => {
          setPrevious(p => (p && p.id === prev?.id ? null : p));
        }, FADE_MS);
        return next;
      });
    });
  }, []);

  const baseStyle: React.CSSProperties = {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    padding: '0 5vw',
    fontSize: 'clamp(32px, 4.5vw, 48px)',
    lineHeight: 1.3,
    color: '#f3f4f6',
    transition: `opacity ${FADE_MS}ms ease-in-out`,
    whiteSpace: 'pre-wrap',
  };

  return (
    <div style={{ position: 'relative', height: '100%', background: '#0a0a0a' }}>
      {previous && (
        <div
          key={`prev-${previous.id}`}
          style={{ ...baseStyle, opacity: 0, fontWeight: previous.verbatim ? 700 : 500 }}
        >
          {previous.text}
        </div>
      )}
      {current && (
        <div
          key={`cur-${current.id}`}
          style={{ ...baseStyle, opacity: 1, fontWeight: current.verbatim ? 700 : 500 }}
        >
          {current.text}
        </div>
      )}
    </div>
  );
}

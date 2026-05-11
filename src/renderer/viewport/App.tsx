import React, { useEffect, useState } from 'react';
import { getViewportApi } from '../shared/ipc-bridge';

export function App() {
  const [caption, setCaption] = useState<{ text: string; verbatim: boolean } | null>(null);

  useEffect(() => {
    return getViewportApi().onNarrate((text, verbatim) => setCaption({ text, verbatim }));
  }, []);

  return (
    <div style={{ height: '100%', position: 'relative', background: '#0a0a0a' }}>
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#444' }}>
        Viewport — surface mounts here.
      </div>
      {caption && (
        <div style={{ position: 'absolute', bottom: 24, left: 24, right: 24, padding: '10px 16px', background: 'rgba(0,0,0,0.78)', color: '#fff', fontSize: 18, fontWeight: caption.verbatim ? 700 : 500, borderRadius: 6, lineHeight: 1.4 }}>
          {caption.text}
        </div>
      )}
    </div>
  );
}

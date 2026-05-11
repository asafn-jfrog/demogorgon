import React, { useEffect, useState } from 'react';
import { TerminalView } from './components/Terminal';
import { getViewportApi } from '../shared/ipc-bridge';

export function App() {
  const [caption, setCaption] = useState<{ text: string; verbatim: boolean } | null>(null);
  const [surface, setSurface] = useState<'terminal' | 'browser'>('terminal');

  useEffect(() => {
    const api = getViewportApi();
    const offNarrate = api.onNarrate((text, verbatim) => setCaption({ text, verbatim }));
    const offSurface = api.onSurfaceSwitch(s => setSurface(s));
    return () => { offNarrate(); offSurface(); };
  }, []);

  return (
    <div style={{ height: '100%', position: 'relative', background: '#0a0a0a' }}>
      {surface === 'terminal' ? (
        <TerminalView />
      ) : (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#666' }}>
          Browser surface — host BrowserView is overlaid by main process.
        </div>
      )}
      {caption && (
        <div style={{ position: 'absolute', bottom: 24, left: 24, right: 24, padding: '10px 16px', background: 'rgba(0,0,0,0.78)', color: '#fff', fontSize: 18, fontWeight: caption.verbatim ? 700 : 500, borderRadius: 6, lineHeight: 1.4, zIndex: 10 }}>
          {caption.text}
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { TerminalView } from './components/Terminal';
import { getViewportApi } from '../shared/ipc-bridge';

export function App() {
  const [surface, setSurface] = useState<'terminal' | 'browser'>('terminal');

  useEffect(() => {
    const api = getViewportApi();
    return api.onSurfaceSwitch(s => setSurface(s));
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
    </div>
  );
}

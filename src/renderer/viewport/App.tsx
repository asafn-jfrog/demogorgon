import React, { useEffect, useState } from 'react';
import { TerminalView } from './components/Terminal';
import { getViewportApi } from '../shared/ipc-bridge';

const ADDRESS_BAR_HEIGHT = 36;

export function App() {
  const [surface, setSurface] = useState<'terminal' | 'browser'>('terminal');
  const [url, setUrl] = useState<string>('');

  useEffect(() => {
    const api = getViewportApi();
    const offSurface = api.onSurfaceSwitch(s => setSurface(s));
    const offUrl = api.onUrlUpdate(u => setUrl(u));
    return () => { offSurface(); offUrl(); };
  }, []);

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#0a0a0a' }}>
      <div
        style={{
          height: ADDRESS_BAR_HEIGHT,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          padding: '0 12px',
          background: '#1a1d24',
          borderBottom: '1px solid #2a2e38',
          color: '#9aa3b2',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: 12,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {surface === 'browser' ? (url || 'about:blank') : ''}
      </div>
      <div style={{ flex: 1, position: 'relative' }}>
        {surface === 'terminal' ? (
          <TerminalView />
        ) : (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#666' }}>
            Browser surface — host BrowserView is overlaid by main process.
          </div>
        )}
      </div>
    </div>
  );
}

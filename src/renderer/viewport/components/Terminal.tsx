import React, { useEffect, useRef } from 'react';
import { Terminal as Xterm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { getViewportApi } from '../../shared/ipc-bridge';

export function TerminalView() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Xterm({
      fontSize: 14,
      fontFamily: 'Menlo, monospace',
      theme: { background: '#0a0a0a', foreground: '#e8ecf3' },
      cursorBlink: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);

    const api = getViewportApi();

    const reportSize = () => {
      try {
        fit.fit();
        api.sendTerminalResize(term.cols, term.rows);
      } catch { /* ignore until mount stabilises */ }
    };
    reportSize();

    const offData = api.onTerminalData(chunk => term.write(chunk));
    const inputSub = term.onData(data => api.sendTerminalInput(data));

    window.addEventListener('resize', reportSize);
    return () => {
      window.removeEventListener('resize', reportSize);
      inputSub.dispose();
      offData();
      term.dispose();
    };
  }, []);

  return <div ref={containerRef} style={{ position: 'absolute', inset: 0, padding: 12 }} />;
}

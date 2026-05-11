import React from 'react';
import { theme } from '../shared/theme';
import { ChatPanel } from './components/ChatPanel';
import { TopBar } from './components/TopBar';

export function App() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: theme.bg, color: theme.text }}>
      <TopBar />
      <div style={{ flex: 1, minHeight: 0 }}>
        <ChatPanel />
      </div>
    </div>
  );
}

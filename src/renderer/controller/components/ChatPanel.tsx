import React, { useEffect, useRef, useState } from 'react';
import { getControllerApi } from '../../shared/ipc-bridge';
import { theme } from '../../shared/theme';

type Msg =
  | { kind: 'user'; text: string }
  | { kind: 'agent'; text: string }
  | { kind: 'system'; text: string; level: 'tool' | 'state' | 'error' };

export function ChatPanel() {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const api = getControllerApi();
    const offAgent = api.onAgentText(text =>
      setMessages(prev => [...prev, { kind: 'agent', text }]),
    );
    const offSystem = api.onSystemEvent(e => {
      const level = e.level === 'state' || e.level === 'error' ? e.level : 'tool';
      setMessages(prev => [...prev, { kind: 'system', text: e.text, level }]);
    });
    return () => { offAgent(); offSystem(); };
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages]);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setMessages(prev => [...prev, { kind: 'user', text }]);
    getControllerApi()
      .sendChat(text)
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        setMessages(prev => [...prev, { kind: 'system', text: `chat send failed: ${msg}`, level: 'error' }]);
      });
    setDraft('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: 12 }}>
        {messages.map((m, i) => <MessageRow key={i} msg={m} />)}
      </div>
      <div style={{ borderTop: `1px solid ${theme.border}`, padding: 8, display: 'flex', gap: 8 }}>
        <input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && send()}
          placeholder="steer the demo…"
          style={{ flex: 1, padding: '8px 10px', background: theme.bg, color: theme.text, border: `1px solid ${theme.border}`, borderRadius: 6 }}
        />
        <button
          onClick={send}
          style={{ padding: '8px 14px', background: theme.accent, color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
        >
          Send
        </button>
      </div>
    </div>
  );
}

function MessageRow({ msg }: { msg: Msg }) {
  if (msg.kind === 'user') {
    return <div style={{ marginBottom: 8, color: theme.text }}><b>you:</b> {msg.text}</div>;
  }
  if (msg.kind === 'agent') {
    return <div style={{ marginBottom: 8, color: theme.text }}><b style={{ color: theme.accent }}>agent:</b> {msg.text}</div>;
  }
  const color = msg.level === 'error' ? theme.bad : msg.level === 'state' ? theme.warn : theme.textDim;
  const prefix = msg.level === 'error' ? '⚠' : msg.level === 'state' ? '●' : '▸';
  return <div style={{ marginBottom: 6, color, fontStyle: 'italic', fontSize: 13 }}>{prefix} {msg.text}</div>;
}

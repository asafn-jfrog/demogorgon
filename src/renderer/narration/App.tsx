import React, { useEffect, useState } from 'react';
import { getNarrationApi } from '../shared/ipc-bridge';
import { AudioQueue } from './audio-queue';
import type { NarrationAudioPayload } from '../../shared/ipc-contracts';

interface Caption {
  text: string;
  verbatim: boolean;
  id: number;
}

const FADE_MS = 300;

const animationStyles = `
@keyframes humanoide_caption_fade_in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
@keyframes humanoide_caption_fade_out {
  from { opacity: 1; }
  to   { opacity: 0; }
}
.humanoide-drag-handle { -webkit-app-region: drag; }
`;

export function App() {
  const [current, setCurrent] = useState<Caption | null>(null);
  const [previous, setPrevious] = useState<Caption | null>(null);

  useEffect(() => {
    let counter = 0;
    const api = getNarrationApi();

    const AudioContextCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) {
      // Not in a browser-like env; renderer should always have it, but be defensive.
      return api.onNarrate(handleNarrate);
    }
    const audioCtx = new AudioContextCtor();
    const queue = new AudioQueue(audioCtx);

    function handleNarrate(text: string, verbatim: boolean) {
      counter += 1;
      const next: Caption = { text, verbatim, id: counter };
      setCurrent(prev => {
        setPrevious(prev);
        window.setTimeout(() => {
          setPrevious(p => (p && p.id === prev?.id ? null : p));
        }, FADE_MS);
        return next;
      });
    }

    const offNarrate = api.onNarrate(handleNarrate);
    const offAudio = api.onAudio((payload: NarrationAudioPayload) => {
      switch (payload.kind) {
        case 'play':
          queue.enqueue({ id: payload.id, samples: payload.samples, sampleRate: payload.sampleRate });
          break;
        case 'pause':
          queue.pause();
          break;
        case 'resume':
          queue.resume();
          break;
        case 'stop':
          queue.clear();
          break;
      }
    });

    return () => {
      offNarrate();
      offAudio();
      void audioCtx.close();
    };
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
    whiteSpace: 'pre-wrap',
  };

  return (
    <div style={{ position: 'relative', height: '100%', background: '#0a0a0a' }}>
      <style>{animationStyles}</style>
      <div
        className="humanoide-drag-handle"
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 24, zIndex: 2 }}
      />
      {previous && (
        <div
          key={`prev-${previous.id}`}
          style={{
            ...baseStyle,
            fontWeight: previous.verbatim ? 700 : 500,
            opacity: 0,
            animation: `humanoide_caption_fade_out ${FADE_MS}ms ease-in-out forwards`,
          }}
        >
          {previous.text}
        </div>
      )}
      {current && (
        <div
          key={`cur-${current.id}`}
          style={{
            ...baseStyle,
            fontWeight: current.verbatim ? 700 : 500,
            opacity: 1,
            animation: `humanoide_caption_fade_in ${FADE_MS}ms ease-in-out`,
          }}
        >
          {current.text}
        </div>
      )}
    </div>
  );
}

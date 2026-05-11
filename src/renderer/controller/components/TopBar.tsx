import React, { useEffect, useState } from 'react';
import { getControllerApi } from '../../shared/ipc-bridge';
import { theme } from '../../shared/theme';
import { StateUpdateSchema, type RunbookListItem } from '../../../shared/ipc-contracts';
import type { DemoStatus } from '../../../shared/types';

export function TopBar() {
  const [runbooks, setRunbooks] = useState<RunbookListItem[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [status, setStatus] = useState<DemoStatus>('idle');
  const [step, setStep] = useState<{ current?: number; total?: number }>({});

  useEffect(() => {
    const api = getControllerApi();
    api.listRunbooks().then(rs => {
      setRunbooks(rs);
      if (rs.length > 0) setSelected(prev => prev || rs[0]!.id);
    }).catch(() => { /* leave empty */ });
    const off = api.onStateUpdate(payload => {
      const parsed = StateUpdateSchema.safeParse(payload);
      if (!parsed.success) return;
      setStatus(parsed.data.status);
      setStep({ current: parsed.data.currentStep, total: parsed.data.totalSteps });
    });
    return off;
  }, []);

  const safeCall = (op: 'pause' | 'resume' | 'stop') => () => {
    try {
      getControllerApi()[op]().catch(() => { /* surface UI errors later if needed */ });
    } catch { /* bridge not yet ready */ }
  };
  const start = () => {
    try {
      getControllerApi().start(selected || undefined).catch(() => { /* surface UI errors later */ });
    } catch { /* bridge not yet ready */ }
  };
  const pause = safeCall('pause');
  const resume = safeCall('resume');
  const stop = safeCall('stop');

  const transportEnabled = {
    start: status === 'idle' || status === 'stopped' || status === 'done' || status === 'errored',
    pause: status === 'running',
    resume: status === 'paused',
    stop: status === 'running' || status === 'paused',
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderBottom: `1px solid ${theme.border}`, background: theme.panel }}>
      <div style={{ fontWeight: 700, color: theme.text }}>agent_humanoide</div>
      <div style={{ flex: 0, marginLeft: 8 }}>
        <select
          value={selected}
          onChange={e => setSelected(e.target.value)}
          style={{ padding: '6px 8px', background: theme.bg, color: theme.text, border: `1px solid ${theme.border}`, borderRadius: 6 }}
        >
          {runbooks.length === 0 && <option value="">no runbooks found</option>}
          {runbooks.map(r => (
            <option key={r.id} value={r.id}>{r.title}</option>
          ))}
        </select>
      </div>
      <div style={{ display: 'flex', gap: 6, marginLeft: 8 }}>
        <Btn label="▶ Start" onClick={start} disabled={!transportEnabled.start} />
        {transportEnabled.resume
          ? <Btn label="▶ Resume" onClick={resume} />
          : <Btn label="⏸ Pause" onClick={pause} disabled={!transportEnabled.pause} />}
        <Btn label="⏹ Stop" onClick={stop} disabled={!transportEnabled.stop} />
      </div>
      <div style={{ marginLeft: 'auto', display: 'flex', gap: 16, alignItems: 'center' }}>
        {step.current !== undefined && step.total !== undefined && (
          <span style={{ color: theme.textDim, fontSize: 13 }}>Step {step.current + 1}/{step.total}</span>
        )}
        <StatusPill status={status} />
      </div>
    </div>
  );
}

interface BtnProps { label: string; onClick: () => void; disabled?: boolean }
function Btn({ label, onClick, disabled }: BtnProps) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{ padding: '6px 12px', background: disabled ? theme.border : theme.accent, color: '#fff', border: 'none', borderRadius: 6, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1 }}
    >
      {label}
    </button>
  );
}

function StatusPill({ status }: { status: DemoStatus }) {
  const colors: Record<DemoStatus, { bg: string; fg: string }> = {
    idle:     { bg: '#252938', fg: '#8a93a8' },
    starting: { bg: '#3a3168', fg: '#cfc3ff' },
    running:  { bg: '#1e4a2e', fg: '#9fe0b3' },
    paused:   { bg: '#5a4a1a', fg: '#ffd17f' },
    stopped:  { bg: '#3a3a3a', fg: '#cccccc' },
    done:     { bg: '#1e4a2e', fg: '#9fe0b3' },
    errored:  { bg: '#5a1f1f', fg: '#ff9c9c' },
  };
  const c = colors[status];
  return <span style={{ background: c.bg, color: c.fg, padding: '4px 10px', borderRadius: 12, fontSize: 12 }}>● {status}</span>;
}

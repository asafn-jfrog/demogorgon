import React from 'react';
import { theme } from '../shared/theme';

export function App() {
  return (
    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: theme.textDim }}>
      Controller window — booted.
    </div>
  );
}

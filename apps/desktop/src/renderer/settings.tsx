import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { SettingsPage } from './SettingsPage.js';
import { applyTheme } from './theme.js';

applyTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsPage />
  </StrictMode>,
);

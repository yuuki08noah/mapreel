import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import '../styles/tokens.css';
import './app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { registerServiceWorker } from './library/appUpdate';
import { keepStorageOnceThereIsWork } from './safety/storageSafety';

// Production only: in development the worker would serve stale modules behind the dev server.
if (import.meta.env.PROD) registerServiceWorker();

keepStorageOnceThereIsWork();

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

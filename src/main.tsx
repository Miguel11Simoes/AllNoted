import { createRoot } from 'react-dom/client';
import { App } from './App';
import { db } from './lib/sync';
import { recorder } from './lib/recorder';
import './styles.css';

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('SW registration failed', e));
}

db.init();
recorder.resumePending().catch((e) => console.warn('resume uploads failed', e));
createRoot(document.getElementById('root')!).render(<App />);

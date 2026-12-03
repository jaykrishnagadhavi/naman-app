import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// Load web fonts asynchronously after first paint so font CSS never blocks LCP
const loadGoogleFonts = () => {
  if (document.querySelector('link[data-abraino-fonts="true"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href =
    'https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=optional';
  link.setAttribute('data-abraino-fonts', 'true');
  document.head.appendChild(link);
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

if (typeof window !== 'undefined') {
  const idleWindow = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof idleWindow.requestIdleCallback === 'function') {
    idleWindow.requestIdleCallback(loadGoogleFonts, { timeout: 2000 });
  } else {
    window.setTimeout(loadGoogleFonts, 300);
  }
}

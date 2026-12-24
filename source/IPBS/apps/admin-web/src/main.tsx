import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ConfigGate } from './components/config-gate';
import { store } from './store';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Provider store={store}>
      <ConfigGate>
        <BrowserRouter basename="/admin">
          <App />
        </BrowserRouter>
      </ConfigGate>
    </Provider>
  </StrictMode>,
);

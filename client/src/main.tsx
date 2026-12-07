import { createRoot } from 'react-dom/client';
import Chat from './Chat';
import './globals.css';

// No StrictMode: the chat effects must run once, matching the previous app.
createRoot(document.getElementById('root')!).render(<Chat />);

import { createRoot } from 'react-dom/client';
import { Root } from './App';
import './styles/tokens.css';
import './styles/app.css';
import './styles/access.css';
import './styles/motion.css';

createRoot(document.getElementById('root')!).render(<Root />);

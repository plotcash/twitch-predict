import {createRoot} from 'react-dom/client';
import {PhantomFunding} from '../../src/ui/phantom-funding.js';
localStorage.setItem('pointsToken','a'.repeat(64));
createRoot(document.getElementById('root')!).render(<PhantomFunding/>);

import {createRoot} from 'react-dom/client';
import {PollarLoginButton} from '../../src/ui/pollar-login-button.js';
createRoot(document.getElementById('root')!).render(<PollarLoginButton onSession={()=>{(window as unknown as {loginCompleted:number}).loginCompleted++;}}/>);

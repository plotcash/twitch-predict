import {createRoot} from 'react-dom/client';
import {PlotPurchaseExperience} from '../../src/ui/plot-funding-panel.js';
localStorage.setItem('pointsToken','a'.repeat(64));
createRoot(document.getElementById('root')!).render(<PlotPurchaseExperience managed={{ready:false,client:null}} checkout={()=>null}/>);

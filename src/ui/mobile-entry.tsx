import React from 'react';
import {createRoot} from 'react-dom/client';
import {PhonePage} from './mobile-app.js';
import {prefetchPlotMarkets} from './lib/markets-prefetch.js';

// Signed-in viewers land on their markets; start that read before React and Crossmint load.
const signedIn=(()=>{try{return !!localStorage.getItem('pointsToken');}catch{return false;}})();
if(!document.body.dataset.mode&&signedIn&&!['#profile','#balance'].includes(location.hash))prefetchPlotMarkets();

createRoot(document.getElementById('phone-root')!).render(<PhonePage/>);

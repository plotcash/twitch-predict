import React from 'react';
import {createRoot} from 'react-dom/client';
import {PhonePage} from './mobile-app.js';

createRoot(document.getElementById('phone-root')!).render(<PhonePage/>);

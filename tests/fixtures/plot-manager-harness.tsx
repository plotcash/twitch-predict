import {createRoot} from 'react-dom/client';
import {PlotStreamerManager} from '../../src/ui/plot-streamer-manager.js';
createRoot(document.getElementById('root')!).render(<div className="phone-app theme-ember"><PlotStreamerManager broadcaster="123" channel="streamer"/></div>);

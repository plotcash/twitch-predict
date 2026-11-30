import {createRoot} from 'react-dom/client';
import {PlotStreamerManager} from '../../src/ui/plot-streamer-manager.js';
import {StreamerManager} from '../../src/ui/streamer-manager.js';
import {demoSnapshot} from '../../src/ui/mobile-app-data.js';

const account=demoSnapshot().account!;
account.streamerChannels=['ramitapai'];
const legacy=new URLSearchParams(location.search).has('legacy');
createRoot(document.getElementById('root')!).render(<div className="phone-app theme-ember"><main className="phone-content">{legacy?<StreamerManager account={account} theme="ember" onRefresh={async()=>{}}/>:<PlotStreamerManager broadcaster="123" channel="streamer"/>}</main></div>);

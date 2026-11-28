'use dom';
import '../../../public/points-ui.css';
import '../../../public/mobile-app.css';
import {DomFonts} from './dom-fonts';
import {SharedMarketPreview} from '../../../src/ui/shared-market-preview';

export default function SharedMarketDom(_props: { dom?: import('expo/dom').DOMProps }) {
 return <><DomFonts/><SharedMarketPreview/></>;
}

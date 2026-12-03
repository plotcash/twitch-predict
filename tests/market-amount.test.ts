import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formatAssetAmount,parseAssetAmount} from '../src/markets/amount.js';

test('asset amounts round trip fractional and large values without losing base units',()=>{
 const asset={id:'credit',symbol:'ABC',decimals:2};
 assert.equal(formatAssetAmount('900719925474099325',asset),'9,007,199,254,740,993.25');
 assert.equal(formatAssetAmount('-5',asset),'-0.05');
 assert.equal(parseAssetAmount('12,50',asset.decimals),1250n);
 assert.equal(parseAssetAmount('0.001',asset.decimals),null);
 assert.equal(parseAssetAmount('1.5',0),null);
});

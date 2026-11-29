import assert from 'node:assert/strict';
import test from 'node:test';
import { hevcSpsSize, hvccSize } from '../src/main/ios/hevc.mjs';

// SPS NAL units produced by x265 for 1179x2556 (cropped from padded 1184x2560) and 750x1334 frames.
const sps1179 = Buffer.from('4201010408000003009e0800000300009690004a10014039a5cb2b349265780b702020004000000300400000030042', 'hex');
const sps750 = Buffer.from('4201010408000003009e080000030000789000bc400a73bbcb2b349265780b702020004000000300400000030042', 'hex');

function hvcc(...nals) {
  const header = Buffer.alloc(22);
  header[0] = 1;
  const arrays = [Buffer.from([nals.length])];
  for (const [type, nal] of nals) {
    const length = Buffer.alloc(2);
    length.writeUInt16BE(nal.length);
    arrays.push(Buffer.from([0x80 | type, 0, 1]), length, nal);
  }
  return new Uint8Array(Buffer.concat([header, ...arrays]));
}

test('reads the cropped size from an HEVC SPS', () => {
  assert.deepEqual(hevcSpsSize(sps1179), { width: 1179, height: 2556 });
  assert.deepEqual(hevcSpsSize(sps750), { width: 750, height: 1334 });
});

test('finds the SPS inside an hvcC record', () => {
  const vps = Buffer.from('40010c01ffff', 'hex');
  assert.deepEqual(hvccSize(hvcc([32, vps], [33, sps1179])), { width: 1179, height: 2556 });
  assert.throws(() => hvccSize(hvcc([32, vps])), /no SPS/);
  assert.throws(() => hvccSize(new Uint8Array([0, 1, 2])), /hvcC/);
});

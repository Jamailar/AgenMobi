// Reads the picture size out of an HEVC decoder configuration record (hvcC).
// The iOS screen stream sends parameter sets out of band, so the size is known
// before the first frame is decoded and the coordinator can map touches without
// waiting on the renderer.

class BitReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.bit = 0;
  }

  read(count) {
    let value = 0;
    for (let i = 0; i < count; i++) {
      const byte = this.bytes[this.bit >> 3];
      if (byte === undefined) throw new RangeError('SPS ended early');
      value = value * 2 + ((byte >> (7 - (this.bit & 7))) & 1);
      this.bit++;
    }
    return value;
  }

  skip(count) {
    this.bit += count;
    if (this.bit > this.bytes.length * 8) throw new RangeError('SPS ended early');
  }

  ue() {
    let zeros = 0;
    while (this.read(1) === 0) {
      if (++zeros > 31) throw new RangeError('Invalid Exp-Golomb code');
    }
    return zeros ? 2 ** zeros - 1 + this.read(zeros) : 0;
  }
}

/** Drops emulation-prevention bytes (00 00 03 → 00 00). */
export function unescapeRbsp(nal) {
  const out = [];
  for (let i = 0; i < nal.length; i++) {
    if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0 && out.at(-1) === 0 && out.at(-2) === 0) continue;
    out.push(nal[i]);
  }
  return Uint8Array.from(out);
}

/** Width and height of the cropped picture described by an HEVC SPS NAL unit (with its 2-byte header). */
export function hevcSpsSize(nal) {
  const bits = new BitReader(unescapeRbsp(nal.subarray(2)));
  bits.skip(4); // sps_video_parameter_set_id
  const maxSubLayersMinus1 = bits.read(3);
  bits.skip(1); // sps_temporal_id_nesting_flag
  // profile_tier_level(1, maxSubLayersMinus1)
  bits.skip(88); // general profile space, tier, idc, compatibility flags and constraint flags
  bits.skip(8); // general_level_idc
  const profilePresent = [];
  const levelPresent = [];
  for (let i = 0; i < maxSubLayersMinus1; i++) {
    profilePresent.push(bits.read(1));
    levelPresent.push(bits.read(1));
  }
  if (maxSubLayersMinus1 > 0) bits.skip(2 * (8 - maxSubLayersMinus1));
  for (let i = 0; i < maxSubLayersMinus1; i++) {
    if (profilePresent[i]) bits.skip(88);
    if (levelPresent[i]) bits.skip(8);
  }
  bits.ue(); // sps_seq_parameter_set_id
  const chromaFormat = bits.ue();
  if (chromaFormat === 3) bits.skip(1); // separate_colour_plane_flag
  let width = bits.ue();
  let height = bits.ue();
  if (bits.read(1)) {
    const left = bits.ue(); const right = bits.ue(); const top = bits.ue(); const bottom = bits.ue();
    const subWidth = chromaFormat === 1 || chromaFormat === 2 ? 2 : 1;
    const subHeight = chromaFormat === 1 ? 2 : 1;
    width -= subWidth * (left + right);
    height -= subHeight * (top + bottom);
  }
  if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384)) throw new RangeError('Invalid SPS size');
  return { width, height };
}

/** Finds the SPS inside an hvcC record and returns the picture size. */
export function hvccSize(record) {
  const bytes = record instanceof Uint8Array ? record : new Uint8Array(record);
  if (bytes.length < 23 || bytes[0] !== 1) throw new RangeError('Not an hvcC record');
  let offset = 22;
  const arrays = bytes[offset++];
  for (let a = 0; a < arrays; a++) {
    const type = bytes[offset] & 0x3f;
    const count = (bytes[offset + 1] << 8) | bytes[offset + 2];
    offset += 3;
    for (let n = 0; n < count; n++) {
      const length = (bytes[offset] << 8) | bytes[offset + 1];
      offset += 2;
      const nal = bytes.subarray(offset, offset + length);
      offset += length;
      if (nal.length !== length) throw new RangeError('hvcC record ended early');
      if (type === 33) return hevcSpsSize(nal);
    }
  }
  throw new RangeError('hvcC record has no SPS');
}

import { platformOf, type PlatformId } from '../shared/platforms.mjs';
import { glyphs } from './platform-glyphs';
import { Icon } from './icons';
import { useApp } from './app-context';

/** A platform's app-icon tile: brand glyph on brand color. `other` is a neutral tile. */
export function PlatformIcon({ platform, size = 24, title }: { platform: PlatformId; size?: number; title?: string }) {
  const { state } = useApp();
  const meta = platformOf(platform, state.customPlatforms);
  const label = title ?? meta.name;
  const radius = Math.round(size * 0.26);
  if (platform.startsWith('custom-')) return <span className="pf pf-custom" style={{ width: size, height: size, borderRadius: radius, fontSize: Math.round(size * 0.58) }}
    title={label} role="img" aria-label={label}>
    {meta.icon ? <img src={meta.icon} alt="" /> : Array.from(meta.name)[0]}
  </span>;
  const glyph = platform === 'other' ? null : glyphs[platform];
  if (!glyph) return <span className="pf pf-other" style={{ width: size, height: size, borderRadius: radius }} title={label} role="img" aria-label={label}>
    <Icon name="user" size={Math.round(size * 0.62)} />
  </span>;
  const inner = Math.round(size * 0.58);
  return <span className="pf" style={{ width: size, height: size, borderRadius: radius, background: glyph.bg }} title={label} role="img" aria-label={label}>
    <svg width={inner} height={inner} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={glyph.d} fill={glyph.fg} /></svg>
  </span>;
}

/** Up to `max` distinct platform tiles, then a "+n". */
export function PlatformStrip({ platforms, size = 16, max = 6 }: { platforms: PlatformId[]; size?: number; max?: number }) {
  const unique = [...new Set(platforms)];
  if (!unique.length) return null;
  return <span className="pf-strip">
    {unique.slice(0, max).map(id => <PlatformIcon key={id} platform={id} size={size} />)}
    {unique.length > max && <span className="pf-more">+{unique.length - max}</span>}
  </span>;
}

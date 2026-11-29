import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SUPPORTED_LOCALES,
  STORAGE_KEY,
  normalizeLocale,
  detectLocale,
  interpolate,
} from '../src/renderer/i18n/core.mjs';
import { en } from '../src/renderer/i18n/en.mjs';
import { zhCN } from '../src/renderer/i18n/zh-CN.mjs';

function extractPlaceholders(text) {
  const matches = text.match(/(?<!\{)\{([a-zA-Z0-9_]+)\}(?!\})/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('i18n core helpers', () => {
  it('exposes supported locales and storage key', () => {
    assert.equal(STORAGE_KEY, 'agenmobi:locale');
    assert.deepEqual(
      SUPPORTED_LOCALES.map((item) => item.id),
      ['en', 'zh-CN'],
    );
  });

  it('normalizes stored locale identifiers strictly', () => {
    assert.equal(normalizeLocale('en'), 'en');
    assert.equal(normalizeLocale('zh-CN'), 'zh-CN');
    assert.equal(normalizeLocale('en-US'), null);
    assert.equal(normalizeLocale('zh-Hans'), null);
    assert.equal(normalizeLocale('fr-FR'), null);
    assert.equal(normalizeLocale(''), null);
    assert.equal(normalizeLocale(null), null);
    assert.equal(normalizeLocale(undefined), null);
  });

  it('detects system locale with English fallback', () => {
    assert.equal(detectLocale('zh-CN'), 'zh-CN');
    assert.equal(detectLocale('zh-TW'), 'zh-CN');
    assert.equal(detectLocale('en-US'), 'en');
    assert.equal(detectLocale('ja-JP'), 'en');
    assert.equal(detectLocale(''), 'en');
    assert.equal(detectLocale(undefined), 'en');
  });

  it('interpolates template variables safely', () => {
    assert.equal(interpolate('Hello {name}', { name: 'World' }), 'Hello World');
    assert.equal(interpolate('{n} devices', { n: 0 }), '0 devices');
    assert.equal(interpolate('{a} + {b}', { a: 1 }), '1 + {b}');
    assert.equal(interpolate('No vars', { a: 1 }), 'No vars');
    assert.equal(interpolate('{a}', { a: undefined }), '{a}');
  });
});

describe('i18n dictionaries', () => {
  const enKeys = Object.keys(en);
  const zhKeys = Object.keys(zhCN);

  it('keeps exact key parity between en and zh-CN', () => {
    const missingInZh = enKeys.filter((k) => !Object.hasOwn(zhCN, k));
    const missingInEn = zhKeys.filter((k) => !Object.hasOwn(en, k));
    assert.deepEqual(missingInZh, [], `Keys missing in zh-CN: ${missingInZh.join(', ')}`);
    assert.deepEqual(missingInEn, [], `Keys missing in en: ${missingInEn.join(', ')}`);
  });

  it('keeps non-empty strings and matching placeholders across locales', () => {
    for (const key of enKeys) {
      assert.equal(typeof en[key], 'string', `en[${key}] must be string`);
      assert.equal(typeof zhCN[key], 'string', `zhCN[${key}] must be string`);
      assert.ok(en[key].length > 0, `en[${key}] must not be empty`);
      assert.ok(zhCN[key].length > 0, `zhCN[${key}] must not be empty`);

      const enVars = extractPlaceholders(en[key]);
      const zhVars = extractPlaceholders(zhCN[key]);
      assert.deepEqual(
        zhVars,
        enVars,
        `Placeholder mismatch for "${key}": en=${JSON.stringify(enVars)} zh-CN=${JSON.stringify(zhVars)}`,
      );
    }
  });

  it('contains no Han characters in the English dictionary', () => {
    const offenders = enKeys.filter((k) => /\p{Script=Han}/u.test(en[k]));
    assert.deepEqual(offenders, [], `Han characters found in en keys: ${offenders.join(', ')}`);
  });
});

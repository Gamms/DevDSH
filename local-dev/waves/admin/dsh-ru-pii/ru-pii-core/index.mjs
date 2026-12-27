// SPDX-License-Identifier: MIT AND Apache-2.0
// Native ESM port of the user's ru_pii/detectors.py. See NOTICE / PROVENANCE.json.
// No I/O, network, child processes, ML libraries or original-value diagnostics.
import data from './patterns.mjs';

export const version = '1.0.0';
const compile = ([source, flags]) => new RegExp(source, flags);
const RX = Object.fromEntries(Object.entries(data.RX).map(([key, value]) => [key, compile(value)]));
const KW = Object.fromEntries(Object.entries(data.KW).map(([key, value]) => [key, compile(value)]));
const ADDRESS_CONTEXT = compile(data.ADDRESS_CONTEXT);
const SECRET_RULES = data.SECRET_RULES.map(([name, rx, group, entropy]) => [name, compile(rx), group, entropy]);
const PASSWORD_BANLIST = new Set(data.PASSWORD_BANLIST);
const HEX_IDENTIFIER = compile(data.HEX_IDENTIFIER);
const NON_NAME_WORDS = new Set(data.NON_NAME_WORDS);
const ACCOUNT_CURRENCIES = new Set(data.ACCOUNT_CURRENCIES);
const SPACE = '[\\p{White_Space}\\u001c-\\u001f]';
const SPACE_RUN = new RegExp(SPACE + '+', 'gu');
const SPACE_ENDS = new RegExp('^' + SPACE + '+|' + SPACE + '+$', 'gu');
const PLACEHOLDER = /\[(?:PERSON|PHONE|EMAIL|CARD|CVC|IBAN|BANK_ACCOUNT|BIK|KPP|INN|SNILS|OGRN|PASSPORT|BIRTH_DATE|ADDRESS|POSTAL_CODE|VEHICLE_PLATE|OMS_POLICY|SECRET|OTP_CODE|IPV4|LOCATION|ORG)(?:_\d+)?\]/gu;

function matches(rx, text) {
  rx.lastIndex = 0;
  return text.matchAll(rx);
}
function has(rx, text) {
  rx.lastIndex = 0;
  return rx.test(text);
}
const digitsOnly = text => text.replace(/\D+/gu, '');
const before = (text, start, width = 40) => [...text.slice(Math.max(0, start - width * 2), start)].slice(-width).join('').toLowerCase();
const around = (text, start, end, width = 40) => (before(text, start, width) + text.slice(start, end) + [...text.slice(end, end + width * 2)].slice(0, width).join('')).toLowerCase();
const fullMatch = (rx, text) => { const m = rx.exec(text); return Boolean(m && m.index === 0 && m[0].length === text.length); };

function luhnOk(digits) {
  let total = 0;
  for (let i = digits.length - 1, n = 0; i >= 0; i--, n++) {
    let d = digits.charCodeAt(i) - 48;
    if (n % 2) { d *= 2; if (d > 9) d -= 9; }
    total += d;
  }
  return total % 10 === 0;
}
function innOk(digits) {
  if (!/^\d+$/u.test(digits)) return false;
  const nums = [...digits].map(Number);
  const ctrl = weights => weights.reduce((sum, weight, i) => sum + weight * nums[i], 0) % 11 % 10;
  if (nums.length === 10) return ctrl([2, 4, 10, 3, 5, 9, 4, 6, 8]) === nums[9];
  return nums.length === 12 && ctrl([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === nums[10]
    && ctrl([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === nums[11];
}
function snilsOk(digits) {
  if (!/^\d{11}$/u.test(digits)) return false;
  if (Number(digits.slice(0, 9)) <= 1001998) return true;
  const total = [...digits.slice(0, 9)].reduce((sum, c, i) => sum + (9 - i) * Number(c), 0);
  const remainder = total < 100 ? total : total % 101;
  return (remainder === 100 ? 0 : remainder) === Number(digits.slice(9));
}
function ogrnOk(digits) {
  if (!/^\d+$/u.test(digits)) return false;
  if (digits.length === 13) return Number(digits.slice(0, 12)) % 11 % 10 === Number(digits[12]);
  return digits.length === 15 && Number(digits.slice(0, 14)) % 13 % 10 === Number(digits[14]);
}
function ibanOk(value) {
  const s = value.replace(SPACE_RUN, '').toUpperCase();
  if (s.length < 15 || s.length > 34 || !/^[A-Z]{2}\d{2}[A-Z0-9]+$/u.test(s)) return false;
  const reordered = s.slice(4) + s.slice(0, 4);
  let mod = 0;
  for (const c of reordered) {
    for (const digit of /[A-Z]/u.test(c) ? String(c.charCodeAt(0) - 55) : c) mod = (mod * 10 + Number(digit)) % 97;
  }
  return mod === 1;
}
function entropy(text) {
  const counts = new Map();
  for (const c of text) counts.set(c, (counts.get(c) ?? 0) + 1);
  const length = [...text].length;
  return [...counts.values()].reduce((sum, count) => sum - count / length * Math.log2(count / length), 0);
}
function accountPlausible(digits) {
  return /^\d{20}$/u.test(digits) && (ACCOUNT_CURRENCIES.has(digits.slice(5, 8)) || data.ACCOUNT_PREFIXES.some(prefix => digits.startsWith(prefix)));
}
function normalize(value) {
  const v = value.replace(SPACE_ENDS, '');
  const digits = digitsOnly(v);
  return digits && digits.length >= [...v].length * 0.5 ? digits : v.replace(SPACE_RUN, ' ').toLowerCase();
}

function collect(text) {
  const found = [];
  function add(entity, match, priority, group = 0) {
    const span = match.indices[group];
    if (span) found.push({ entity, start: span[0], end: span[1], priority });
  }
  function simple(entity, rx, priority, group = 0) {
    for (const match of matches(rx, text)) add(entity, match, priority, group);
  }

  // Preserve the legacy ordering: equal priority/length overlaps keep the first.
  simple('EMAIL', RX.EMAIL, 100);
  for (const [name, rx, group, minEntropy] of SECRET_RULES) {
    for (const m of matches(rx, text)) {
      const value = m[group];
      if (!value || (name === 'password' && PASSWORD_BANLIST.has(value.toLowerCase()))) continue;
      if (['keyword_token', 'prefixed_token', 'long_token', 'oauth_token', 'http_auth', 'api_key_header'].includes(name) && has(HEX_IDENTIFIER, value)) continue;
      if (minEntropy && entropy(value) < minEntropy) continue;
      add('SECRET', m, 110, group);
    }
  }
  simple('OTP_CODE', RX.OTP_CODE, 40, 1);
  for (const m of matches(RX.IBAN, text)) if (ibanOk(m[0])) add('IBAN', m, 92);
  for (const m of matches(RX.BANK_ACCOUNT, text)) {
    if (accountPlausible(digitsOnly(m[0])) || has(KW.account, before(text, m.index, 60))) add('BANK_ACCOUNT', m, 95);
  }
  const seenCards = new Set();
  for (const rx of [RX.CARD, RX.CARD_BRAND]) {
    for (const m of matches(rx, text)) {
      const digits = digitsOnly(m[0]);
      const key = `${m.index}:${m.index + m[0].length}`;
      if (digits.length < 13 || digits.length > 19 || !luhnOk(digits) || seenCards.has(key)) continue;
      seenCards.add(key);
      add(digits.length === 16 && has(KW.oms, before(text, m.index)) ? 'OMS_POLICY' : 'CARD', m, 90);
    }
  }
  for (const m of matches(RX.CARD_KEYWORD, text)) {
    const digits = digitsOnly(m[1]);
    if (digits.length >= 13 && digits.length <= 19 && !seenCards.has(m.indices[1].join(':'))) add('CARD', m, 88, 1);
  }
  for (const m of matches(RX.CVC, text)) add('CVC', m, 35, m.indices[1] ? 1 : 2);
  for (const m of matches(RX.CVC_CARD_CONTEXT, text)) {
    if (/карт|cvc|cvv|платеж|платёж|оплат/u.test(before(text, m.index, 120))) add('CVC', m, 34, 1);
  }
  for (const m of matches(RX.SNILS, text)) {
    if (snilsOk(digitsOnly(m[0])) && (m[0].includes('-') || m[0].includes(' ') || has(KW.snils, before(text, m.index)))) add('SNILS', m, 85);
  }
  for (const m of matches(RX.INN, text)) if (innOk(m[0])) add('INN', m, 80);
  for (const m of matches(RX.OGRN, text)) if (ogrnOk(m[0])) add('OGRN', m, 75);
  simple('KPP', RX.KPP, 70, 1);
  for (const m of matches(RX.BIK, text)) if (has(KW.bik, around(text, m.index, m.index + m[0].length, 30))) add('BIK', m, 70);
  for (const m of matches(RX.PASSPORT_KEYWORD, text)) {
    let start = m.indices[1][0];
    const series = /сери[яи]/iu.exec(m[0].slice(0, start - m.index));
    if (series) start = m.index + series.index;
    found.push({ entity: 'PASSPORT', start, end: m.indices[1][1], priority: 72 });
  }
  simple('PASSPORT', RX.PASSPORT_PRINT, 68);
  for (const m of matches(RX.PASSPORT, text)) {
    const ctx = before(text, m.index, 50);
    if (/[А-ЯA-Z]/u.test(m[0]) || fullMatch(/\d{2}[ \-]\d{2}[ \-]\d{6}/u, m[0])
      || /паспорт|серия|сер\.|№|номер|удостовер|документ|ву(?![\p{L}\p{N}_])|водительск|права/u.test(ctx)) add('PASSPORT', m, 70);
  }
  for (const m of matches(RX.PASSPORT_FOREIGN, text)) if (has(KW.passport_foreign, before(text, m.index, 50))) add('PASSPORT', m, 65);
  for (const m of matches(RX.PHONE, text)) {
    const length = digitsOnly(m[0]).length;
    if (length === 10 || length === 11) add('PHONE', m, 60);
  }
  for (const m of matches(RX.BIRTH_DATE, text)) if (has(KW.birth, before(text, m.index))) add('BIRTH_DATE', m, 50);
  simple('VEHICLE_PLATE', RX.VEHICLE_PLATE, 50);
  simple('ADDRESS', RX.ADDRESS, 65);
  simple('ADDRESS', RX.ADDRESS_BARE, 62);
  for (const m of matches(RX.ADDRESS_CITY, text)) if (has(ADDRESS_CONTEXT, before(text, m.index, 60))) add('ADDRESS', m, 60);
  for (const m of matches(RX.ADDRESS_LOWER, text)) {
    if (has(ADDRESS_CONTEXT, before(text, m.index, 80)) || /\d/u.test(m[0])) add('ADDRESS', m, 58);
  }
  simple('ADDRESS', RX.ADDRESS_KEYWORD, 56, 1);
  for (const m of matches(RX.POSTAL_CODE, text)) if (has(KW.postal, around(text, m.index, m.index + m[0].length))) add('POSTAL_CODE', m, 40);
  const nonName = word => NON_NAME_WORDS.has(word) || NON_NAME_WORDS.has(word[0].toUpperCase() + word.slice(1).toLowerCase());
  const looksLikeName = words => !words.some(nonName);
  for (const [rx, priority] of [[RX.PERSON_FIO, 55], [RX.PERSON_INITIALS, 45], [RX.PERSON_SHORT, 42]]) {
    rx.lastIndex = 0;
    let m;
    while ((m = rx.exec(text)) !== null) {
      const words = m[0].split(SPACE_RUN).filter(Boolean);
      if (words.length && nonName(words[0])) { rx.lastIndex = m.index + words[0].length + 1; continue; }
      if (looksLikeName(words)) add('PERSON', m, priority);
    }
  }
  for (const m of matches(RX.PERSON_LOWER, text)) if (looksLikeName(m[0].split(SPACE_RUN).filter(Boolean))) add('PERSON', m, 40);
  simple('PERSON', RX.PERSON_ROLE, 38, 1);
  // IPV4 was disabled by default in the source and remains disabled here.
  return found;
}

function resolveOverlaps(detections) {
  const ordered = detections.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  let current;
  for (const d of ordered) {
    if (!current || d.start >= current.end) {
      if (current) merged.push(current);
      current = { ...d, bestLength: d.end - d.start };
    } else {
      current.end = Math.max(current.end, d.end);
      if (d.priority > current.priority || (d.priority === current.priority && d.end - d.start > current.bestLength)) {
        current.entity = d.entity;
        current.priority = d.priority;
        current.bestLength = d.end - d.start;
      }
    }
  }
  if (current) merged.push(current);
  return merged;
}

/** Local text masker. One instance is one alias scope. Raw aliases stay private. */
export class PiiMasker {
  #aliases = new Map();
  #counters = new Map();
  #reserved = new Set();

  /** Return only text, changed and category counts; never original values/spans. */
  mask(text) {
    if (typeof text !== 'string') throw new TypeError('PII: ожидается текстовая строка');
    const counts = {};
    if (!text) return { text, changed: false, counts };
    const protectedRanges = [];
    for (const m of matches(PLACEHOLDER, text)) {
      protectedRanges.push([m.index, m.index + m[0].length]);
      this.#reserved.add(m[0]);
    }
    // Ignore only matches inside a marker. A secret spanning a marker plus raw
    // text must still be masked, otherwise a marker would shield its raw tail.
    const detections = resolveOverlaps(collect(text).filter(d => !protectedRanges.some(([start, end]) => d.start >= start && d.end <= end)));
    if (!detections.length) return { text, changed: false, counts };
    const parts = [];
    let pos = 0;
    for (const d of detections) {
      const key = d.entity + '\u0000' + normalize(text.slice(d.start, d.end));
      let alias = this.#aliases.get(key);
      if (!alias) {
        let counter = this.#counters.get(d.entity) ?? 0;
        do { alias = `[${d.entity}_${++counter}]`; } while (this.#reserved.has(alias));
        this.#counters.set(d.entity, counter);
        this.#aliases.set(key, alias);
        this.#reserved.add(alias);
      }
      counts[d.entity] = (counts[d.entity] ?? 0) + 1;
      parts.push(text.slice(pos, d.start), alias);
      pos = d.end;
    }
    parts.push(text.slice(pos));
    return { text: parts.join(''), changed: true, counts };
  }
}

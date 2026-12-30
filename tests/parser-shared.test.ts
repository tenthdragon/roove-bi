import test from 'node:test';
import assert from 'node:assert/strict';
import { toNum } from '../lib/parser-shared';

test('ad spend text with decimal dots is not inflated 100 times', () => {
  assert.equal(toNum('499589.91'), 499589.91);
  assert.equal(toNum('129534.78'), 129534.78);
  assert.equal(toNum('499589.9'), 499589.9);
  assert.equal(toNum('499589.9100'), 499589.91);
  assert.equal(toNum(499589.91), 499589.91);
});

test('existing Indonesian formats and international mixed separators work', () => {
  for (const value of ['499.589,91', '499589,91', '499,589.91', ' 499589.91 ']) {
    assert.equal(toNum(value), 499589.91);
  }
  assert.equal(toNum('499.589'), 499589);
  assert.equal(toNum('1.234.567'), 1234567);
  assert.equal(toNum('-499.589,91'), -499589.91);
  assert.equal(toNum('-499589.91'), -499589.91);
  assert.equal(toNum('0.50'), 0.5);
});

test('missing, malformed and non-finite values do not become partial amounts', () => {
  for (const value of [null, undefined, '', 'N/A', '123abc', '1.2.3', NaN, Infinity]) {
    assert.equal(toNum(value), 0);
  }
});

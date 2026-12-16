import test from 'node:test';
import assert from 'node:assert/strict';
import { MAC_SLIDER, MAC_SLIDER_LEAD, macSliderGeometry, macSliderWidth } from '../lib/utils/macSliderGeometry';

const W = 700;
const HALF = MAC_SLIDER.THUMB_W / 2;

test('container is the track plus a lead on each side', () => {
  assert.equal(MAC_SLIDER_LEAD, MAC_SLIDER.PAD + MAC_SLIDER.ICON + MAC_SLIDER.GAP);
  assert.equal(macSliderWidth(W), W + 2 * MAC_SLIDER_LEAD);
});

test('empty volume: thumb rests on the left end, nothing blue beyond the thumb centre', () => {
  const g = macSliderGeometry(0, W);
  assert.equal(g.thumbX, 0);
  assert.equal(g.split, HALF);
  assert.equal(g.filledW, HALF);
  assert.equal(g.emptyX + g.emptyW, W);
});

test('full volume: thumb rests on the right end and the empty line is only the half behind it', () => {
  const g = macSliderGeometry(1, W);
  assert.equal(g.thumbX, W - MAC_SLIDER.THUMB_W);
  assert.equal(g.emptyW, HALF);
  assert.equal(g.filledW + g.emptyW, W);
});

test('mid volume: thumb centre sits at fill * track width', () => {
  const g = macSliderGeometry(0.5, W);
  assert.equal(g.split, W / 2);
  assert.equal(g.filledW + g.emptyW, W);
});

test('the filled and empty lines always meet and cover the whole track', () => {
  for (let i = 0; i <= 100; i++) {
    const g = macSliderGeometry(i / 100, W);
    assert.equal(g.emptyX, g.filledW === W ? W : g.split);
    assert.equal(g.filledW + g.emptyW, W, `fill ${i}%`);
    assert.ok(g.thumbX >= 0 && g.thumbX + MAC_SLIDER.THUMB_W <= W, `thumb inside track at ${i}%`);
    assert.ok(Number.isInteger(g.thumbX) && Number.isInteger(g.filledW) && Number.isInteger(g.emptyW), `whole pixels at ${i}%`);
  }
});

test('out-of-range and non-numeric fill is clamped, never NaN', () => {
  assert.deepEqual(macSliderGeometry(-3, W), macSliderGeometry(0, W));
  assert.deepEqual(macSliderGeometry(9, W), macSliderGeometry(1, W));
  assert.deepEqual(macSliderGeometry(NaN, W), macSliderGeometry(0, W));
});

test('works for the smaller anchored track', () => {
  const g = macSliderGeometry(0.4, 300);
  assert.equal(g.filledW + g.emptyW, 300);
  assert.ok(g.thumbX >= 0 && g.thumbX + MAC_SLIDER.THUMB_W <= 300);
});

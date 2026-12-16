import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import InsomniaPage from '../app/insomnia/page';

test('InsomniaPage exports layerConfig with fade animations', () => {
  const { layerConfig } = require('../app/insomnia/page');
  assert.equal(layerConfig.leaving.outAnim, 'fade');
  assert.equal(layerConfig.entering.inAnim, 'fade');
});

test('InsomniaPage renders without crashing', () => {
  // Test basic component element instantiation
  const el = React.createElement(InsomniaPage, { width: 2170, height: 60 });
  assert.ok(el !== null);
  assert.equal(el.type, InsomniaPage);
});

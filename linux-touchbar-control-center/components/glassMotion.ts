/* Motion and control proportions adapted from One More Think's Liquid Glass.
 * https://github.com/bilalgursen/liquid-glass
 * MIT License
 *
 * Copyright (c) 2026 Bilal Abdullah Gürşen
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

// Match the kit's angular frequency and damping ratio on react-spring's
// unit-mass integrator. Stop below a fraction of a display pixel.
export function glassSpring(omega: number, damping: number) {
  return { tension: omega ** 2, friction: 2 * omega * damping, precision: 0.005, restVelocity: 0.0001 };
}

export const PRESS = glassSpring(16, 0.6);
export const SWELL_X = glassSpring(17, 0.42);
export const SWELL_Y = glassSpring(12, 0.34);
export const DRAG = glassSpring(40, 1);

export function saturate(value: number) {
  return Math.min(1, Math.max(0, value));
}

// A lens can overshoot slightly. Its opacity must stay in the unit interval.
export function lensProgress(value: number) {
  return Math.min(1.15, Math.max(-0.12, value));
}

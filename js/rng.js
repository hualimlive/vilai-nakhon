// Fair randomness: uses the device's cryptographic RNG with rejection sampling (no modulo bias).
// Nothing here ever looks at the game state, so dice cannot favour or punish any player.

const buf = new Uint32Array(1);

/** Uniform integer in [0, n). */
export function randInt(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  let x;
  do {
    crypto.getRandomValues(buf);
    x = buf[0];
  } while (x >= limit);
  return x % n;
}

/** Uniform float in [0, 1). */
export function rand() {
  return randInt(1 << 30) / (1 << 30);
}

/** In-place Fisher–Yates shuffle. */
export function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function pick(arr) {
  return arr[randInt(arr.length)];
}

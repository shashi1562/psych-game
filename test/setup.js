// The game store reads localStorage at construction time.
if (typeof globalThis.localStorage === 'undefined') {
  const mem = new Map()
  globalThis.localStorage = {
    getItem:    k => (mem.has(k) ? mem.get(k) : null),
    setItem:    (k, v) => mem.set(k, String(v)),
    removeItem: k => mem.delete(k),
    clear:      () => mem.clear(),
  }
}

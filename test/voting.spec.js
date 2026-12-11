import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

// ── Firebase is never reached: every write is a spy ──────────────────
// vi.mock factories are hoisted above imports, so shared spies go in vi.hoisted.
const h = vi.hoisted(() => ({
  updateDoc: vi.fn(() => Promise.resolve()),
  commit:    vi.fn(() => Promise.resolve()),
  push:      vi.fn(),
  authState: { user: { uid: 'me' }, init: vi.fn() },
}))
vi.mock('@/firebase.js', () => ({ db: {}, auth: {}, ensureAuth: vi.fn() }))
vi.mock('firebase/firestore', () => ({
  doc: (...a) => ({ path: a.slice(1).join('/') }),
  collection: (...a) => ({ path: a.slice(1).join('/') }),
  setDoc: vi.fn(() => Promise.resolve()),
  updateDoc: h.updateDoc,
  onSnapshot: vi.fn(() => vi.fn()),
  getDocs: vi.fn(() => Promise.resolve({ empty: true, docs: [] })),
  writeBatch: () => ({ set: vi.fn(), update: vi.fn(), commit: h.commit }),
  serverTimestamp: () => ({ __ts: true }),
  deleteDoc: vi.fn(() => Promise.resolve()),
}))
vi.mock('@/utils/sounds.js', () => ({
  sounds: new Proxy({}, { get: () => vi.fn() })
}))
vi.mock('vue-router', () => ({
  useRoute:  () => ({ params: { roomId: 'room1' } }),
  useRouter: () => ({ push: h.push }),
}))
vi.mock('@/stores/auth.js', () => ({ useAuthStore: () => h.authState }))

import GameView       from '@/views/GameView.vue'
import { useGameStore } from '@/stores/game.js'

const OPTS = [
  { id: 'me',       text: 'my bluff', isReal: false },
  { id: 'p2',       text: 'p2 bluff', isReal: false },
  { id: '__real__', text: 'REAL',     isReal: true  },
]

function room(over = {}) {
  return {
    id: 'room1', hostId: 'me', status: 'voting',
    currentRound: 1, totalRounds: 8,
    question: { cat: 'Geo', q: 'Q?', real: 'REAL' },
    submissions: {}, votes: {}, options: OPTS,
    settings: { rounds: 8, writingTime: 45 },
    ...over,
  }
}
function players(over = {}) {
  return [
    { id: 'me', uid: 'me', name: 'Me', avatar: '😎', isConnected: true, score: 0 },
    { id: 'p2', uid: 'p2', name: 'P2', avatar: '🦊', isConnected: true, score: 0 },
    { id: 'p3', uid: 'p3', name: 'P3', avatar: '🐼', isConnected: true, score: 0 },
    ...(over.extra || []),
  ].map(p => ({ ...p, ...(over[p.uid] || {}) }))
}

let store
async function setup({ r = {}, p = {}, uid = 'me' } = {}) {
  h.authState.user = { uid }
  setActivePinia(createPinia())
  store = useGameStore()
  store.room    = room(r)
  store.players = players(p)
  store.myUid   = uid
  const w = mount(GameView, {
    global: { provide: { showToast: vi.fn() } },
  })
  await flushPromises(); await nextTick()
  return w
}
const optButtons = w => w.findAll('button.opt-card')

beforeEach(() => { vi.clearAllMocks() })

describe('voting: changing your pick', () => {
  it('lets you change your selection after picking', async () => {
    const w = await setup()
    const spy = vi.spyOn(store, 'submitVote').mockResolvedValue()

    await optButtons(w)[1].trigger('click')          // pick p2
    expect(spy).toHaveBeenCalledWith('room1', 'me', 'p2')

    store.room = { ...store.room, votes: { me: 'p2' } }   // firestore echoes back
    await nextTick()

    await optButtons(w)[2].trigger('click')          // change to __real__
    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy).toHaveBeenLastCalledWith('room1', 'me', '__real__')
  })

  it('highlights the pick read from room state (survives reload)', async () => {
    const w = await setup({ r: { votes: { me: 'p2' } } })
    expect(optButtons(w)[1].classes()).toContain('selected')
    expect(optButtons(w)[0].classes()).not.toContain('selected')
  })

  it('ignores a click on the option you already picked (no redundant write)', async () => {
    const w = await setup({ r: { votes: { me: 'p2' } } })
    const spy = vi.spyOn(store, 'submitVote').mockResolvedValue()
    await optButtons(w)[1].trigger('click')
    expect(spy).not.toHaveBeenCalled()
  })

  it('refuses to vote for your own bluff', async () => {
    const w = await setup()
    const spy = vi.spyOn(store, 'submitVote').mockResolvedValue()
    await optButtons(w)[0].trigger('click')
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('voting: no countdown', () => {
  it('starts no timer on entering voting and zeroes the clock', async () => {
    setActivePinia(createPinia())
    const s = useGameStore()
    s.room = room({ status: 'writing' }); s.players = players(); s.myUid = 'me'
    const timerSpy = vi.spyOn(s, 'startTimer')
    const w = mount(GameView, { global: { provide: { showToast: vi.fn() } } })
    await flushPromises()
    timerSpy.mockClear()

    s.room = { ...s.room, status: 'voting' }
    await nextTick(); await flushPromises()

    expect(timerSpy).not.toHaveBeenCalled()
    expect(s.timeLeft).toBe(0)
    w.unmount()
  })
})

describe('voting: auto-advance', () => {
  it('host reveals once every connected player has picked', async () => {
    const w = await setup()
    const spy = vi.spyOn(store, 'startReveal').mockResolvedValue()

    store.room = { ...store.room, votes: { me: 'a', p2: 'b' } }
    await nextTick(); await flushPromises()
    expect(spy).not.toHaveBeenCalled()            // p3 still out

    store.room = { ...store.room, votes: { me: 'a', p2: 'b', p3: 'c' } }
    await nextTick(); await flushPromises()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('a disconnected player does not stall the room', async () => {
    const w = await setup({ p: { p3: { isConnected: false } } })
    const spy = vi.spyOn(store, 'startReveal').mockResolvedValue()

    store.room = { ...store.room, votes: { me: 'a', p2: 'b' } }
    await nextTick(); await flushPromises()
    expect(spy).toHaveBeenCalledTimes(1)          // p3 ignored
  })

  it('a non-host never advances the round', async () => {
    const w = await setup({ uid: 'p2' })
    const spy = vi.spyOn(store, 'startReveal').mockResolvedValue()

    store.room = { ...store.room, votes: { me: 'a', p2: 'b', p3: 'c' } }
    await nextTick(); await flushPromises()
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('double-advance guard (scoring runs once)', () => {
  it('rapid host clicks reveal only once', async () => {
    const w = await setup()
    let resolve
    const spy = vi.spyOn(store, 'startReveal').mockImplementation(() => new Promise(r => { resolve = r }))
    const btn = w.findAll('button').find(b => b.text().includes('Show Results'))
    expect(btn).toBeTruthy()

    btn.trigger('click'); btn.trigger('click'); btn.trigger('click')
    await nextTick(); await flushPromises()
    expect(spy).toHaveBeenCalledTimes(1)
    resolve?.()
  })

  it('host click and the all-voted watcher together still reveal once', async () => {
    const w = await setup()
    let resolve
    const spy = vi.spyOn(store, 'startReveal').mockImplementation(() => new Promise(r => { resolve = r }))
    const btn = w.findAll('button').find(b => b.text().includes('Show Results'))

    btn.trigger('click')
    store.room = { ...store.room, votes: { me: 'a', p2: 'b', p3: 'c' } }
    await nextTick(); await flushPromises()
    expect(spy).toHaveBeenCalledTimes(1)
    resolve?.()
  })
})

describe('writing phase still gated on connected players', () => {
  it('host opens voting once every connected player has written', async () => {
    const w = await setup({ r: { status: 'writing' }, p: { p3: { isConnected: false } } })
    const spy = vi.spyOn(store, 'startVoting').mockResolvedValue()

    store.room = { ...store.room, submissions: { me: 'x', p2: 'y' } }
    await nextTick(); await flushPromises()
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('tally display', () => {
  it('shows picks over connected players, not the whole roster', async () => {
    const w = await setup({ r: { votes: { me: 'a' } }, p: { p3: { isConnected: false } } })
    expect(w.find('.tally-num').text()).toBe('1/2')
  })
})

// ── Edge cases found by auditing the change, not by the happy path ───
describe('edge cases', () => {
  it('host arriving mid-phase with every vote already in still reveals', async () => {
    // watch() only fires on a false->true transition. A host who reloads
    // mid-vote never sees that edge, so onPhaseChange must catch it.
    // The spy has to be installed BEFORE mount for this to mean anything.
    h.authState.user = { uid: 'me' }
    setActivePinia(createPinia())
    store = useGameStore()
    store.room    = room({ votes: { me: 'a', p2: 'b', p3: 'c' } })
    store.players = players()
    store.myUid   = 'me'
    const spy = vi.spyOn(store, 'startReveal').mockResolvedValue()

    const w = mount(GameView, { global: { provide: { showToast: vi.fn() } } })
    await flushPromises(); await nextTick(); await flushPromises()

    expect(spy).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('a player dropping mid-vote unblocks a stalled round', async () => {
    const w = await setup()
    const spy = vi.spyOn(store, 'startReveal').mockResolvedValue()
    store.room = { ...store.room, votes: { me: 'a', p2: 'b' } }
    await nextTick(); await flushPromises()
    expect(spy).not.toHaveBeenCalled()          // waiting on p3

    store.players = store.players.map(p => p.uid === 'p3' ? { ...p, isConnected: false } : p)
    await nextTick(); await flushPromises()
    expect(spy).toHaveBeenCalledTimes(1)        // p3 dropped -> round proceeds
  })

  it('the writing countdown still advances the round when it expires', async () => {
    // Drive the real interval with fake timers and assert the advance actually
    // happens - poking timeLeft by hand would never invoke the onEnd callback.
    vi.useFakeTimers()
    h.authState.user = { uid: 'me' }
    setActivePinia(createPinia())
    store = useGameStore()
    store.room    = room({ status: 'writing' })
    store.players = players()
    store.myUid   = 'me'
    const spy = vi.spyOn(store, 'startVoting').mockResolvedValue()

    const w = mount(GameView, { global: { provide: { showToast: vi.fn() } } })
    await nextTick()
    expect(store.timeLeft).toBe(45)

    await vi.advanceTimersByTimeAsync(46000)
    expect(spy).toHaveBeenCalledTimes(1)

    w.unmount()
    vi.useRealTimers()
  })

  it('shows the letter of the option you picked', async () => {
    const w = await setup({ r: { votes: { me: '__real__' } } })
    expect(w.text()).toContain('You picked')
    expect(w.text()).toMatch(/You picked\s*C/)
  })

  it('a solo connected player can still finish the round', async () => {
    const w = await setup({ p: { p2: { isConnected: false }, p3: { isConnected: false } } })
    const spy = vi.spyOn(store, 'startReveal').mockResolvedValue()
    store.room = { ...store.room, votes: { me: '__real__' } }
    await nextTick(); await flushPromises()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('an empty room never auto-advances (no divide-by-zero advance)', async () => {
    const w = await setup({ p: { me: { isConnected: false }, p2: { isConnected: false }, p3: { isConnected: false } } })
    const spy = vi.spyOn(store, 'startReveal').mockResolvedValue()
    store.room = { ...store.room, votes: {} }
    await nextTick(); await flushPromises()
    expect(spy).not.toHaveBeenCalled()
  })

  it('a player joining mid-vote re-opens the round rather than skipping them', async () => {
    const w = await setup()
    const spy = vi.spyOn(store, 'startReveal').mockResolvedValue()
    store.room = { ...store.room, votes: { me: 'a', p2: 'b' } }
    store.players = store.players.filter(p => p.uid !== 'p3')
    await nextTick(); await flushPromises()
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { useSrsStore } from '../docs/.vitepress/theme/composables/useSrsStore.ts'

const day = 86_400_000
const card = (hanzi, temaCode = 'T0', subtema = 'Comida y colores') => ({
  id: hanzi, hanzi, hanziChars: [...hanzi], temaCode, subtema,
  deck: `Chino::${temaCode}::${subtema}`
})

test('baraja antes del corte dentro del tema, o entre todos con el ajuste opcional', t => {
  t.mock.method(Math, 'random', () => 0)
  const cards = [card('甲'), card('乙', 'T2'), card('丙', 'T0', 'Aula'), card('丁', 'T1')]
  const store = useSrsStore(cards, [])
  store.updateSettings({ dailyNewLimit: 1 })
  assert.deepEqual(store.sessionQueue.value, ['丙'])
  store.updateSettings({ randomNewAcrossTopics: true })
  assert.deepEqual(store.sessionQueue.value, ['乙'])
})

test('elige los repasos menos atrasados antes del corte e intercala el cupo de nuevas', () => {
  const cards = [...'甲乙丙丁戊己庚辛壬'].map((ch, i) => card(ch, i % 2 ? 'T1' : 'T0'))
  const store = useSrsStore(cards, [])
  const now = Date.now()
  const states = Object.fromEntries(cards.slice(0, 6).map((c, i) =>
    [c.id, { status: 'review', dueAt: now - i * day }]))
  store.importProgressJson(JSON.stringify({
    cards: states, settings: { dailyNewLimit: 2, dailyReviewLimit: 5 }
  }))
  const queue = store.sessionQueue.value
  assert.deepEqual(queue.filter(id => id in states), [...'甲乙丙丁戊'])
  assert.deepEqual(new Set(queue.filter(id => !(id in states))), new Set('庚壬'))
  assert.deepEqual(queue.map(id => id in states), [true, true, false, true, false, true, true])
  while (store.currentCard.value) store.rateCurrentCard('good')
  store.rebuildQueue()
  assert.deepEqual(store.sessionQueue.value, [])
})

test('práctica completa por submazo y tema, sin modificar estados ni cupos', () => {
  const food = [card('吃'), card('吃饭'), card('好吃'), ...Array.from({ length: 30 }, (_, i) =>
    card(String.fromCodePoint(0x5000 + i)))]
  const store = useSrsStore([...food, card('书', 'T0', 'Aula'), card('晚', 'T2')], [])
  store.updateSettings({ deckFilter: food[0].deck, dailyNewLimit: 0, studyMode: 'writing' })
  store.discardCard(food[3].id)
  const snapshot = () => JSON.stringify([store.cardStates.value, store.dailyLog.value])
  const before = snapshot()
  store.startFreePractice()
  const ids = store.sessionQueue.value
  assert.deepEqual(new Set(ids), new Set(food.filter(c => c !== food[3]).map(c => c.id)))
  assert.equal(ids.length, new Set(ids).size)
  assert.ok(ids.indexOf('吃') > Math.max(ids.indexOf('吃饭'), ids.indexOf('好吃')))
  store.rateCurrentCard('again')
  while (store.currentCard.value) store.rateCurrentCard('good')
  assert.equal(snapshot(), before)
  store.updateSettings({ deckFilter: 'Chino::T0', studyMode: 'recognition' })
  assert.ok(store.sessionQueue.value.includes('书'))
  assert.ok(!store.sessionQueue.value.includes('晚'))
  store.rebuildQueue()
  assert.deepEqual(store.sessionQueue.value, [])
})

test('tres fallos consecutivos, pausa reversible, persistencia y caducidad', () => {
  const cards = [card('吃')]
  const store = useSrsStore(cards, [])
  store.updateSettings({ randomNewAcrossTopics: true })
  for (const rating of ['again', 'hard', 'again', 'again']) store.rateCurrentCard(rating)
  const loaded = useSrsStore(cards, [])
  assert.equal(loaded.importProgressJson(store.exportProgressJson()).ok, true)
  assert.equal(loaded.settings.value.randomNewAcrossTopics, true)
  assert.deepEqual(loaded.sessionQueue.value, ['吃'])
  loaded.rateCurrentCard('again')
  assert.deepEqual(loaded.sessionQueue.value, [])
  loaded.undoLastAction()
  assert.deepEqual(loaded.sessionQueue.value, ['吃'])
  loaded.rateCurrentCard('again')
  store.importProgressJson(loaded.exportProgressJson())
  store.startFreePractice()
  assert.deepEqual(store.sessionQueue.value, [])
  const until = store.cardStates.value['吃'].snoozedUntil
  store.rebuildQueue(until - 1)
  assert.equal(store.snoozedCards.value.length, 1)
  store.rebuildQueue(until)
  assert.deepEqual(store.sessionQueue.value, ['吃'])
  loaded.wakeCard('吃')
  assert.deepEqual(loaded.sessionQueue.value, ['吃'])
})

// Account analytics snapshots: the rules shared by the website, its save check and the API.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  accountSnapshotProblems, accountSnapshotSaveProblem, accountSnapshotsOf, addAccountSnapshot, cleanAccountSnapshots, metricsFor, periodDays,
  periodLabel, periodStartFor, updateAccountSnapshot,
} from './accountAnalytics.mjs'
import { cleanCards } from '../server/planner.mjs'

const NOW = '2026-12-28T10:00'
const account = (id, platform, snapshots = []) => ({ id, kind: 'account', title: id, platform, handle: id, snapshots })
const snap = (id, capturedAt, metrics, extra = {}) => ({ id, capturedAt, periodStart: '2026-12-21', periodEnd: '2026-12-27', createdAt: '2026-12-28T02:00:00Z', updatedAt: '', source: 'manual', metrics, notes: '', ...extra })
const codes = (problems) => problems.map((item) => item.code)

test('each platform has its own metrics and labels', () => {
  assert.deepEqual(metricsFor('youtube').map((m) => m.key), ['followers', 'followersGained', 'followersLost', 'views', 'reach', 'likes', 'comments', 'shares', 'watchTime', 'returningViewers', 'linkClicks'])
  assert.ok(metricsFor('instagram').some((m) => m.key === 'saves' && m.availability === 'yes'))
  assert.ok(metricsFor('tiktok').some((m) => m.key === 'saves' && m.availability === 'maybe'))
  assert.ok(!metricsFor('youtube').some((m) => m.key === 'profileVisits'))
  assert.equal(metricsFor('youtube')[0].label, 'Total subscribers')
  assert.equal(metricsFor('instagram')[0].label, 'Total followers')
})

test('stored snapshots keep only real values and the platform’s metrics; oldest capture first', () => {
  const list = cleanAccountSnapshots([
    snap('b', '2026-12-28T09:00', { followers: 1200, views: '', likes: null, saves: 4, profileVisits: 0 }),
    snap('a', '2026-12-21T09:00', { followers: 1100 }),
    { id: 'bad', capturedAt: 'yesterday' },
  ], 'youtube')
  assert.deepEqual(list.map((item) => item.id), ['a', 'b'])
  assert.deepEqual(list[1].metrics, { followers: 1200 }) // blank and null are unknown; YouTube has no saves or profile visits
  const ig = cleanAccountSnapshots([snap('c', '2026-12-28T09:00', { profileVisits: 0, saves: 4 })], 'instagram')
  assert.deepEqual(ig[0].metrics, { profileVisits: 0, saves: 4 }) // a real zero is kept
})

test('the capture time and the reporting period are checked', () => {
  const acc = account('ig', 'instagram')
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T11:00', { followers: 1 }), { now: NOW })), ['future_date'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', { views: 5 }, { periodStart: '', periodEnd: '' }), { now: NOW })), ['period_required'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', { followers: 900 }, { periodStart: '', periodEnd: '' }), { now: NOW })), []) // a total alone needs no period
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', { views: 5 }, { periodEnd: '' }), { now: NOW })), ['incomplete_period'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', { views: 5 }, { periodStart: '2026-12-27', periodEnd: '2026-12-20' }), { now: NOW })), ['invalid_period'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-26T09:00', { views: 5 }), { now: NOW })), ['period_after_capture'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('x', '2026-12-28T09:00', {}), { now: NOW })), ['empty'])
  assert.deepEqual(codes(accountSnapshotProblems(account('yt', 'youtube'), snap('x', '2026-12-28T09:00', { saves: 3 }), { now: NOW })), ['not_available'])
})

test('history is kept: adding never replaces, duplicates are refused, a correction keeps the same id', () => {
  let acc = account('ig', 'instagram')
  acc = addAccountSnapshot(acc, snap('s1', '2026-12-21T09:00', { followers: 1000 }, { periodStart: '', periodEnd: '' }))
  acc = addAccountSnapshot(acc, snap('s2', '2026-12-28T09:00', { followers: 1080, followersGained: 95, followersLost: 15, views: 20400 }))
  assert.deepEqual(accountSnapshotsOf(acc).map((item) => item.id), ['s2', 's1'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('s3', '2026-12-28T09:00', { followers: 2 }), { now: NOW })), ['duplicate'])
  assert.deepEqual(codes(accountSnapshotProblems(acc, snap('s3', '2026-12-28T08:00', { followers: 1080, followersGained: 95, followersLost: 15, views: 20400 }), { now: NOW })), ['duplicate'])
  const fixed = { ...acc.snapshots[1], metrics: { ...acc.snapshots[1].metrics, views: 21400 } }
  assert.deepEqual(accountSnapshotProblems(acc, fixed, { now: NOW, replacing: 's2' }), [])
  acc = updateAccountSnapshot(acc, fixed)
  assert.equal(acc.snapshots.length, 2)
  assert.equal(acc.snapshots.find((item) => item.id === 's2').metrics.views, 21400)
})

test('several accounts keep separate histories, even with the same capture time', () => {
  const cards = cleanCards([
    account('a', 'instagram', [snap('s', '2026-12-28T09:00', { followers: 1000 })]),
    account('b', 'instagram', [snap('s', '2026-12-28T09:00', { followers: 5000 })]),
  ])
  assert.deepEqual(cards.map((card) => card.snapshots[0].metrics.followers), [1000, 5000])
  assert.deepEqual(accountSnapshotProblems(cards[1], snap('t', '2026-12-28T08:00', { followers: 1000 }), { now: NOW }), [])
})

test('website saves: no two snapshots at the same time, and nothing new captured in the future', () => {
  const before = account('ig', 'instagram', [snap('s1', '2026-12-21T09:00', { followers: 1 })])
  assert.match(accountSnapshotSaveProblem(before, { ...before, snapshots: [...before.snapshots, snap('s2', '2026-12-21T09:00', { followers: 2 })] }, NOW), /same time/)
  assert.match(accountSnapshotSaveProblem(before, { ...before, snapshots: [...before.snapshots, snap('s2', '2026-12-29T09:00', { followers: 2 })] }, NOW), /future/)
  assert.equal(accountSnapshotSaveProblem(before, { ...before, snapshots: [...before.snapshots, snap('s2', '2026-12-28T09:00', { followers: 2 })] }, NOW), '')
})

test('reporting periods: days counted with both ends, presets end on the capture date', () => {
  assert.equal(periodDays('2026-12-22', '2026-12-28'), 7)
  assert.equal(periodStartFor('2026-12-28', 7), '2026-12-22')
  assert.equal(periodStartFor('2026-03-01', 28), '2026-02-02')
  assert.equal(periodLabel('2026-12-22', '2026-12-28'), '7 days: Dec 22 – Dec 28')
  assert.equal(periodDays('', '2026-12-28'), null)
})

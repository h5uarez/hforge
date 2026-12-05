import { afterEach, expect, it, vi } from 'vitest'
import { driveFiles, workoutWeek } from './drive-exchange.js'
import { createPlanUndo } from './plan-share.js'

afterEach(() => vi.unstubAllGlobals())

it('keeps Sunday and the preceding Monday together across the new year', () => {
  expect(workoutWeek('2027-01-03')).toEqual(['2026-12-28', '2027-01-03'])
  expect(workoutWeek('2027-01-04')[0]).toBe('2027-01-04')
})

it('reuses reserved IDs after a retry, updates the weekly file and reads the fixed plan', async () => {
  const saved = new Map()
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    expect(opts.headers.Authorization).toBe('Bearer token')
    const { pathname, searchParams } = new URL(url)
    const id = pathname.split('/').pop()
    if (opts.method === 'POST') {
      const file = JSON.parse(opts.body)
      if (saved.has(file.id)) return Response.json({}, { status: 409 })
      saved.set(file.id, { ...file, content: '' })
      return Response.json(file)
    }
    const file = saved.get(id)
    if (!file) return Response.json({}, { status: 404 })
    if (opts.method === 'PATCH') file.content = opts.body
    if (searchParams.get('alt') === 'media') return new Response(file.content)
    return Response.json(file)
  }))
  const drive = driveFiles('token')
  const link = { folder: 'athlete', plan: 'next' }
  await drive.connect(link, 'Humberto')
  await drive.connect(link, 'Humberto')
  await drive.exportWeek(link, 'week', 'weekly.json', '{"reps":4}')
  await drive.exportWeek(link, 'week', 'weekly.json', '{"reps":5}')
  expect(saved.size).toBe(3)
  expect(saved.get('week').content).toBe('{"reps":5}')
  saved.get('next').content = '{"hforge_plan":1}'
  expect(await drive.readPlan(link)).toBe(saved.get('next').content)
  saved.get('next').parents = ['other']
  await expect(drive.readPlan(link)).rejects.toThrow()
})

it('lets the user import again after undoing the replacement', () => {
  const previous = { routines: [], driveExchange: { folder: 'folder' } }
  const imported = { routines: [{ id: 'one' }], driveExchange: { folder: 'folder', imported: 'digest' } }
  expect(createPlanUndo(previous, imported)(imported).driveExchange.imported).toBeUndefined()
})

it('lists JSON plans across pages and downloads the selected file only from the linked folder', async () => {
  const link = { folder: 'athlete', plan: 'default', weeks: { monday: 'backup' } }
  const drive = driveFiles('token')
  const fetcher = vi.fn(async url => {
    const { pathname, searchParams } = new URL(url)
    if (pathname.endsWith('/chosen')) return searchParams.has('alt') ? new Response('plan') : Response.json({ parents: ['athlete'] })
    if (pathname.endsWith('/moved')) return Response.json({ parents: ['another-folder'] })
    expect(searchParams.get('q')).toBe("'athlete' in parents and trashed = false")
    return Response.json(searchParams.has('pageToken') ? { files: [{ id: 'chosen', name: 'W4.JSON' }] } :
      { nextPageToken: 'next', files: [{ id: 'backup', name: 'week.json' }, { id: 'photo', name: 'photo.jpg' }] })
  })
  vi.stubGlobal('fetch', fetcher)
  expect(await drive.listPlans(link)).toEqual([{ id: 'chosen', name: 'W4.JSON' }])
  expect(await drive.readPlan(link, 'chosen')).toBe('plan')
  await expect(drive.readPlan(link, 'moved')).rejects.toThrow()
})

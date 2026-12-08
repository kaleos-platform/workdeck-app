/** @jest-environment node */
import { runLoop, runOnce, type Deps } from '../index'
import { HermesUnreachableError, type HermesClient } from '../hermes-client'
import type { ActiveRun, RunState } from '../run-state'
import type { ClaimedTurn, WorkdeckClient } from '../workdeck-client'

const turn = (over: Partial<ClaimedTurn> = {}): ClaimedTurn => ({
  id: 't1',
  workId: 'wk1',
  sessionKey: 'wd:ag1:C1:1.1:t',
  untrustedContext: false,
  prompt: 'hello',
  files: [],
  credential: 'wdk_turn_abc',
  deadlineAt: new Date(1_000_000).toISOString(),
  ...over,
})

function setup(init: { state?: ActiveRun | null; now?: () => number } = {}) {
  const events: string[] = []
  let stored: ActiveRun | null = init.state ?? null
  const state: RunState = {
    read: jest.fn(() => stored),
    write: jest.fn((r: ActiveRun) => {
      events.push(`state.write(${r.runId})`)
      stored = r
    }),
    clear: jest.fn(() => {
      events.push('state.clear')
      stored = null
    }),
  }
  const hermes = {
    ping: jest.fn(async () => undefined),
    start: jest.fn(async () => 'run_1'),
    status: jest.fn<ReturnType<HermesClient['status']>, [string]>(async () => ({
      state: 'completed',
      output: 'answer',
    })),
    stop: jest.fn(async () => undefined),
  } satisfies HermesClient
  const workdeck = {
    claim: jest.fn(async (): Promise<ClaimedTurn | null> => turn()),
    file: jest.fn(async () => ({ mediaType: 'image/png', base64: 'AAA' })),
    submit: jest.fn(async () => undefined),
  } satisfies WorkdeckClient
  const setActive = jest.fn((c: string | null) => {
    events.push(`setActive(${c})`)
  })
  let t = 0
  const deps: Deps = {
    workdeck,
    hermes,
    state,
    setActive,
    workerId: 'w1',
    sleep: jest.fn(async (ms: number) => {
      t += ms
    }),
    now: init.now ?? (() => t),
    pollMs: 10,
    maxHermesFailures: 3,
    log: jest.fn(),
  }
  return { deps, hermes, workdeck, state, setActive, events, stored: () => stored }
}

describe('runOnce', () => {
  it('claim → start(turn:<id>, key=<id>) → completed → submit ok → setActive(null) → state clear', async () => {
    const s = setup()
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.hermes.start).toHaveBeenCalledWith({
      sessionId: 'turn:t1',
      idempotencyKey: 't1',
      prompt: 'hello',
      images: [],
    })
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: true, text: 'answer' })
    expect(s.events).toEqual([
      'state.write(null)',
      'setActive(wdk_turn_abc)',
      'state.write(run_1)',
      'setActive(null)',
      'state.clear',
    ])
  })

  it('이미지 첨부는 내려받아 start 에 넘긴다', async () => {
    const s = setup()
    s.workdeck.claim.mockResolvedValue(
      turn({ files: [{ id: 'F1', name: 'a.png', mimetype: 'image/png', size: 3 }] })
    )
    await runOnce(s.deps)
    expect(s.workdeck.file).toHaveBeenCalledWith('t1', 'F1')
    expect(s.hermes.start).toHaveBeenCalledWith(
      expect.objectContaining({ images: [{ mediaType: 'image/png', base64: 'AAA' }] })
    )
  })

  it('failed → submit ok:false, state clear', async () => {
    const s = setup()
    s.hermes.status.mockResolvedValue({
      state: 'failed',
      output: undefined,
      error: 'boom',
    } as never)
    await runOnce(s.deps)
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: false, error: expect.any(String) })
    expect(s.state.clear).toHaveBeenCalled()
    expect(s.setActive).toHaveBeenLastCalledWith(null)
  })

  it('deadline → stop → submit ok:false; 종료 확인 전엔 state 유지', async () => {
    const s = setup({ now: () => 2_000_000 }) // 이미 deadline(1_000_000) 경과
    let polls = 0
    s.hermes.status.mockImplementation(async () => {
      polls++
      return polls < 3 ? { state: 'running' as const } : { state: 'cancelled' as const }
    })
    s.workdeck.submit.mockImplementation(async () => {
      // 제출 시점에는 종료가 확인돼 있어야 하고, 그 뒤에야 state 가 지워진다.
      expect(polls).toBe(3)
      expect(s.state.clear).not.toHaveBeenCalled()
    })
    await runOnce(s.deps)
    expect(s.hermes.stop).toHaveBeenCalledTimes(1)
    expect(s.state.clear).toHaveBeenCalledTimes(1)
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: false, error: expect.any(String) })
  })

  it('종료 확인 못 한 채 Hermes 가 N회 연속 안 닿으면 state 를 지우지 않고 던진다', async () => {
    const s = setup()
    s.hermes.status.mockRejectedValue(new HermesUnreachableError('down'))
    await expect(runOnce(s.deps)).rejects.toBeInstanceOf(HermesUnreachableError)
    expect(s.state.clear).not.toHaveBeenCalled()
    expect(s.workdeck.submit).not.toHaveBeenCalled()
    expect(s.setActive).toHaveBeenLastCalledWith(null)
  })

  it('state 에 남은 run 이 running 이면 claim 하지 않고 stop 만 요청', async () => {
    const s = setup({
      state: {
        turnId: 'old',
        idempotencyKey: 'old',
        runId: 'run_old',
        start: { sessionId: 'turn:old', prompt: 'p', images: [] },
      },
    })
    s.hermes.status.mockResolvedValue({ state: 'running' })
    expect(await runOnce(s.deps)).toBe('blocked')
    expect(s.workdeck.claim).not.toHaveBeenCalled()
    expect(s.hermes.stop).toHaveBeenCalledWith('run_old')
    expect(s.state.clear).not.toHaveBeenCalled()
    expect(s.setActive).not.toHaveBeenCalled()
  })

  it('state 의 run 이 종료돼 있으면 그 작업을 실패 제출하고 state 를 지운다(claim 은 다음 턴)', async () => {
    const s = setup({
      state: {
        turnId: 'old',
        idempotencyKey: 'old',
        runId: 'run_old',
        start: { sessionId: 'turn:old', prompt: 'p', images: [] },
      },
    })
    s.hermes.status.mockResolvedValue({ state: 'interrupted' })
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.workdeck.submit).toHaveBeenCalledWith('old', { ok: false, error: expect.any(String) })
    expect(s.state.clear).toHaveBeenCalled()
    expect(s.workdeck.claim).not.toHaveBeenCalled()
  })

  it('state 의 run 상태 확인 실패 → claim 하지 않음', async () => {
    const s = setup({
      state: {
        turnId: 'old',
        idempotencyKey: 'old',
        runId: 'run_old',
        start: { sessionId: 'turn:old', prompt: 'p', images: [] },
      },
    })
    s.hermes.status.mockRejectedValue(new Error('500'))
    await expect(runOnce(s.deps)).rejects.toThrow()
    expect(s.workdeck.claim).not.toHaveBeenCalled()
    expect(s.state.clear).not.toHaveBeenCalled()
  })

  it('start 전에 state(runId:null) 를 먼저 씀 — start 가 throw 해도 state 남음', async () => {
    const s = setup()
    s.hermes.start.mockRejectedValue(new Error('conn reset'))
    await expect(runOnce(s.deps)).rejects.toThrow('conn reset')
    expect(s.events[0]).toBe('state.write(null)')
    expect(s.stored()).toMatchObject({ turnId: 't1', idempotencyKey: 't1', runId: null })
    expect(s.state.clear).not.toHaveBeenCalled()
    expect(s.setActive).toHaveBeenLastCalledWith(null)
  })

  it('state 에 runId 없음 + 같은 키 재전송 → 같은 run 확정되면 중지·종료 확인 뒤 정리', async () => {
    const s = setup({
      state: {
        turnId: 'old',
        idempotencyKey: 'old',
        runId: null,
        start: { sessionId: 'turn:old', prompt: 'p', images: [] },
      },
    })
    s.hermes.start.mockResolvedValue('run_replayed')
    s.hermes.status.mockResolvedValue({ state: 'cancelled' })
    await runOnce(s.deps)
    expect(s.hermes.start).toHaveBeenCalledWith({
      sessionId: 'turn:old',
      idempotencyKey: 'old',
      prompt: 'p',
      images: [],
    })
    expect(s.workdeck.submit).toHaveBeenCalledWith('old', { ok: false, error: expect.any(String) })
    expect(s.state.clear).toHaveBeenCalled()
  })

  it('state 에 runId 없음 + 재전송 확정 실패 → claim 하지 않음, 중계 비활성', async () => {
    const s = setup({
      state: {
        turnId: 'old',
        idempotencyKey: 'old',
        runId: null,
        start: { sessionId: 'turn:old', prompt: 'p', images: [] },
      },
    })
    s.hermes.start.mockRejectedValue(new HermesUnreachableError('down'))
    await expect(runOnce(s.deps)).rejects.toBeInstanceOf(HermesUnreachableError)
    expect(s.workdeck.claim).not.toHaveBeenCalled()
    expect(s.setActive).not.toHaveBeenCalled()
    expect(s.state.clear).not.toHaveBeenCalled()
  })

  it('submit 네트워크 실패 → 같은 본문 최대 3회', async () => {
    const s = setup()
    s.workdeck.submit.mockRejectedValue(new Error('net'))
    await runOnce(s.deps)
    expect(s.workdeck.submit).toHaveBeenCalledTimes(3)
    const bodies = s.workdeck.submit.mock.calls.map((c) => JSON.stringify(c))
    expect(new Set(bodies).size).toBe(1)
    expect(s.state.clear).toHaveBeenCalled() // run 은 이미 종료 확인됨
  })
})

describe('runLoop', () => {
  it('SIGTERM: 새 claim 없음, 진행 중 run 은 제출 후 종료', async () => {
    const s = setup()
    let stop = false
    s.workdeck.claim.mockImplementation(async () => {
      stop = true // claim 직후 SIGTERM
      return turn()
    })
    await runLoop(s.deps, {
      stopped: () => stop,
      sleep: async () => undefined,
      exit: jest.fn(),
      idleMs: 1,
    })
    expect(s.workdeck.claim).toHaveBeenCalledTimes(1)
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: true, text: 'answer' })
  })

  it('Hermes 연속 미도달 N회 → exit(1)', async () => {
    const s = setup()
    s.hermes.ping.mockRejectedValue(new HermesUnreachableError('down'))
    const exit = jest.fn()
    await runLoop(s.deps, { stopped: () => false, sleep: async () => undefined, exit, idleMs: 1 })
    expect(s.hermes.ping).toHaveBeenCalledTimes(3)
    expect(exit).toHaveBeenCalledWith(1)
    expect(s.workdeck.claim).not.toHaveBeenCalled()
  })
})

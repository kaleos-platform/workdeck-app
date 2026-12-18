/** @jest-environment node */
import { runLoop, runOnce, type Deps } from '../index'
import {
  HermesRejectedError,
  HermesRunNotFoundError,
  HermesUnreachableError,
  type HermesClient,
} from '../hermes-client'
import type { ActiveRun, RunState } from '../run-state'
import { WorkdeckHttpError, type ClaimedTurn, type WorkdeckClient } from '../workdeck-client'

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
    stop: jest.fn<ReturnType<HermesClient['stop']>, [string]>(async () => 'stopped'),
  } satisfies HermesClient
  const workdeck = {
    claim: jest.fn(async (): Promise<ClaimedTurn | null> => turn()),
    file: jest.fn(async () => ({ mediaType: 'image/png', base64: 'AAA' })),
    submit: jest.fn(async () => undefined),
    turnStatus: jest.fn<Promise<string>, [string]>(async () => 'RUNNING'),
    runEnded: jest.fn<Promise<void>, [string, { uncertain: boolean }]>(async () => undefined),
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
    graceMs: 5000,
    maxHermesFailures: 3,
    turnCheckMs: 10,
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
      'state.write(null)', // claim 직후 pre-start 기록
      'state.write(null)', // start 직전 runId:null 기록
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
      expect(polls).toBeGreaterThanOrEqual(3)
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

describe('runOnce (보강)', () => {
  const old = {
    turnId: 'old',
    idempotencyKey: 'old',
    runId: null,
    start: { sessionId: 'turn:old', prompt: 'p', images: [] },
  }
  it('start 가 400 류로 거절되면 run 이 없으므로 실패 제출 + state 삭제 후 계속', async () => {
    const s = setup()
    s.hermes.start.mockRejectedValue(new HermesRejectedError('hermes start 422'))
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: false, error: expect.any(String) })
    expect(s.state.clear).toHaveBeenCalled()
    expect(s.setActive).toHaveBeenLastCalledWith(null)
  })

  it('recover 실패 제출 문구는 재시작 때문이라고 단정하지 않는다', async () => {
    const s = setup({ state: { ...old, runId: 'r' } })
    s.hermes.status.mockResolvedValue({ state: 'failed' })
    await runOnce(s.deps)
    const body = (
      s.workdeck.submit.mock.calls as unknown as Array<[string, { error: string }]>
    )[0][1]
    expect(body.error).not.toMatch(/restart/)
  })

  it('중단·실패로 끝난 run 은 5초 유예 뒤 한 번 더 확인하고 나서 제출한다', async () => {
    const s = setup()
    s.hermes.status.mockResolvedValue({ state: 'cancelled' })
    await runOnce(s.deps)
    expect(s.deps.sleep).toHaveBeenCalledWith(5000)
    expect(s.hermes.status).toHaveBeenCalledTimes(2)
    // 유예 중 다시 진행 중으로 보이면 계속 기다린다.
    const s2 = setup()
    const seq = ['failed', 'running', 'failed', 'failed']
    s2.hermes.status.mockImplementation(async () => ({ state: seq.shift() as 'failed' }))
    await runOnce(s2.deps)
    expect(s2.workdeck.submit).toHaveBeenCalledTimes(1)
    expect(s2.hermes.status.mock.calls.length).toBeGreaterThanOrEqual(4)
  })

  it('failed 의 error 가 빈 문자열이면 state 이름을 쓴다', async () => {
    const s = setup()
    s.hermes.status.mockResolvedValue({ state: 'failed', error: '' })
    await runOnce(s.deps)
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: false, error: 'failed' })
  })

  it('submit 이 4xx 면 재시도하지 않는다(5xx·네트워크만 재시도)', async () => {
    const s = setup()
    s.workdeck.submit.mockRejectedValue(new WorkdeckHttpError(403, 'submit 403'))
    await runOnce(s.deps)
    expect(s.workdeck.submit).toHaveBeenCalledTimes(1)
    expect(s.state.clear).toHaveBeenCalled()
    const s2 = setup()
    s2.workdeck.submit.mockRejectedValue(new WorkdeckHttpError(503, 'submit 503'))
    await runOnce(s2.deps)
    expect(s2.workdeck.submit).toHaveBeenCalledTimes(3)
  })

  it('deadlineAt 이 잘못된 값이어도 즉시 stop 하지 않는다(now+20분으로 대체)', async () => {
    const s = setup()
    s.workdeck.claim.mockResolvedValue(turn({ deadlineAt: 'garbage' }))
    const seq: Array<'running' | 'completed'> = ['running', 'completed']
    s.hermes.status.mockImplementation(async () => ({ state: seq.shift()!, output: 'x' }))
    await runOnce(s.deps)
    expect(s.hermes.stop).not.toHaveBeenCalled()
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: true, text: 'x' })
  })

  it('status 5xx 도 연속 N회면 exhausted 로 던진다', async () => {
    const s = setup()
    s.hermes.status.mockRejectedValue(new HermesUnreachableError('hermes status 503'))
    const e = await runOnce(s.deps).catch((x) => x)
    expect(e).toBeInstanceOf(HermesUnreachableError)
    expect(e.exhausted).toBe(true)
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

describe('fail-closed (칸 해제·취소 전파·복구)', () => {
  const lost = {
    turnId: 'old',
    idempotencyKey: 'old',
    runId: null,
    start: { sessionId: 'turn:old', prompt: 'p', images: [] },
  }

  it('정상 완료: 제출 → runEnded(uncertain:false) → state clear 순서', async () => {
    const s = setup()
    const order: string[] = []
    s.workdeck.submit.mockImplementation(async () => void order.push('submit'))
    s.workdeck.runEnded.mockImplementation(
      async (_t, o) => void order.push(`runEnded:${o.uncertain}`)
    )
    await runOnce(s.deps)
    expect(order).toEqual(['submit', 'runEnded:false'])
    expect(s.state.clear).toHaveBeenCalled()
  })

  it.each([
    ['QUEUED 가 아닌 취소(FAILED)', 'FAILED'],
    ['DONE', 'DONE'],
  ])(
    'claim 응답 뒤·start 직전 턴 상태가 %s → start 0회, 제출 0회, runEnded 1회',
    async (_n, status) => {
      const s = setup()
      s.workdeck.turnStatus.mockResolvedValue(status)
      expect(await runOnce(s.deps)).toBe('worked')
      expect(s.hermes.start).not.toHaveBeenCalled()
      expect(s.workdeck.submit).not.toHaveBeenCalled()
      expect(s.workdeck.runEnded).toHaveBeenCalledTimes(1)
      expect(s.workdeck.runEnded).toHaveBeenCalledWith('t1', { uncertain: false })
      expect(s.setActive).not.toHaveBeenCalled()
    }
  )

  it('첨부 다운로드 중 취소 → 다운로드 뒤 확인에서 start 0회, runEnded 1회', async () => {
    const s = setup()
    s.workdeck.claim.mockResolvedValue(
      turn({ files: [{ id: 'F1', name: 'a.png', mimetype: 'image/png', size: 3 }] })
    )
    s.workdeck.file.mockImplementation(async () => {
      s.workdeck.turnStatus.mockResolvedValue('FAILED') // 다운로드 도중 취소
      return { mediaType: 'image/png', base64: 'AAA' }
    })
    await runOnce(s.deps)
    expect(s.hermes.start).not.toHaveBeenCalled()
    expect(s.workdeck.runEnded).toHaveBeenCalledTimes(1)
  })

  it('첨부 실패 → 실패 제출 + runEnded', async () => {
    const s = setup()
    s.workdeck.claim.mockResolvedValue(
      turn({ files: [{ id: 'F1', name: 'a.png', mimetype: 'image/png', size: 3 }] })
    )
    s.workdeck.file.mockRejectedValue(new Error('x'))
    await runOnce(s.deps)
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: false, error: expect.any(String) })
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('t1', { uncertain: false })
  })

  it('시작 전 턴 상태 확인이 계속 실패 → start 0회, 실패 제출, runEnded', async () => {
    const s = setup()
    s.workdeck.turnStatus.mockRejectedValue(new Error('net'))
    await runOnce(s.deps)
    expect(s.hermes.start).not.toHaveBeenCalled()
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: false, error: expect.any(String) })
    expect(s.workdeck.runEnded).toHaveBeenCalledTimes(1)
  })

  it('start 응답 직후 취소 → 첫 확인에서 stop, 종료 확인 뒤 제출 없이 runEnded', async () => {
    const s = setup()
    s.workdeck.turnStatus.mockResolvedValueOnce('RUNNING').mockResolvedValue('FAILED') // 시작 전 OK, 직후 취소
    let stopped = false
    s.hermes.stop.mockImplementation(async () => {
      stopped = true
      return 'stopped'
    })
    s.hermes.status.mockImplementation(async () =>
      stopped ? { state: 'cancelled' as const } : { state: 'running' as const }
    )
    await runOnce(s.deps)
    expect(s.hermes.stop).toHaveBeenCalledTimes(1)
    expect(s.workdeck.submit).not.toHaveBeenCalled()
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('t1', { uncertain: false })
    expect(s.state.clear).toHaveBeenCalled()
  })

  it('완료 관측과 취소 경쟁 → 결과 제출 0회, runEnded 1회', async () => {
    const s = setup() // status: 즉시 completed
    // 시작 전·주기 확인은 RUNNING, 완료 관측 뒤 재확인에서 취소가 보인다.
    s.workdeck.turnStatus
      .mockResolvedValueOnce('RUNNING')
      .mockResolvedValueOnce('RUNNING')
      .mockResolvedValue('FAILED')
    await runOnce(s.deps)
    expect(s.workdeck.submit).not.toHaveBeenCalled()
    expect(s.workdeck.runEnded).toHaveBeenCalledTimes(1)
  })

  it('턴 상태 3회 연속 실패 → stop → 실패 제출 → runEnded', async () => {
    const s = setup()
    s.workdeck.turnStatus.mockResolvedValueOnce('RUNNING').mockRejectedValue(new Error('net'))
    let stopped = false
    s.hermes.stop.mockImplementation(async () => {
      stopped = true
      return 'stopped'
    })
    s.hermes.status.mockImplementation(async () =>
      stopped ? { state: 'cancelled' as const } : { state: 'running' as const }
    )
    await runOnce(s.deps)
    expect(s.hermes.stop).toHaveBeenCalledTimes(1)
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: false, error: expect.any(String) })
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('t1', { uncertain: false })
  })

  it('runId null 복구 → start 0회, 실패 제출, runEnded({uncertain:true}), 기록 삭제', async () => {
    const s = setup({ state: { ...lost } })
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.hermes.start).not.toHaveBeenCalled()
    expect(s.workdeck.submit).toHaveBeenCalledWith('old', { ok: false, error: expect.any(String) })
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('old', { uncertain: true })
    expect(s.state.clear).toHaveBeenCalled()
    expect(s.workdeck.claim).not.toHaveBeenCalled()
  })

  it('start 응답 유실(throw) 뒤 재시작 → 위와 같음', async () => {
    const s = setup()
    s.hermes.start.mockRejectedValue(new Error('conn reset'))
    await expect(runOnce(s.deps)).rejects.toThrow('conn reset')
    expect(s.stored()).toMatchObject({ turnId: 't1', runId: null })
    // 재시작: 같은 state 로 새 연결기
    const s2 = setup({ state: s.stored() })
    await runOnce(s2.deps)
    expect(s2.hermes.start).not.toHaveBeenCalled()
    expect(s2.workdeck.runEnded).toHaveBeenCalledWith('t1', { uncertain: true })
  })

  it('Hermes 409(run_not_active) 복구 → 종료로 처리(제출 + runEnded)', async () => {
    const s = setup({ state: { ...lost, runId: 'run_old' } })
    s.hermes.status.mockResolvedValue({ state: 'running' })
    s.hermes.stop.mockResolvedValue('not_active')
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.workdeck.submit).toHaveBeenCalledWith('old', { ok: false, error: expect.any(String) })
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('old', { uncertain: false })
    expect(s.state.clear).toHaveBeenCalled()
  })

  it('runEnded 실패 → 재시도, 영구 실패면 기록 유지(endPending)·blocked, 다음엔 claim 없이 runEnded 만 재시도', async () => {
    const s = setup()
    s.workdeck.runEnded.mockRejectedValue(new Error('net'))
    expect(await runOnce(s.deps)).toBe('blocked')
    expect(s.workdeck.runEnded).toHaveBeenCalledTimes(3)
    expect(s.state.clear).not.toHaveBeenCalled()
    expect(s.stored()).toMatchObject({ turnId: 't1', endPending: { uncertain: false } })
    s.workdeck.claim.mockClear()
    expect(await runOnce(s.deps)).toBe('blocked')
    expect(s.workdeck.claim).not.toHaveBeenCalled()
    expect(s.hermes.start).toHaveBeenCalledTimes(1)
    // 복구되면 claim 없이 정리만 하고 끝
    s.workdeck.runEnded.mockResolvedValue(undefined)
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.state.clear).toHaveBeenCalled()
    expect(s.workdeck.claim).not.toHaveBeenCalled()
  })

  it('uncertain 로 막은 뒤 claim 이 null 이면 30분마다 칸 막힘 로그', async () => {
    const s = setup({ state: { ...lost } })
    await runOnce(s.deps) // uncertain
    s.workdeck.claim.mockResolvedValue(null)
    const logs = () =>
      (s.deps.log as jest.Mock).mock.calls.filter((c) => /칸 막힘/.test(c[0])).length
    const before = logs()
    expect(await runOnce(s.deps)).toBe('idle')
    expect(logs()).toBe(before)
    await s.deps.sleep(31 * 60_000)
    await runOnce(s.deps)
    expect(logs()).toBe(before + 1)
  })

  it('claim 직후 pre-start 기록을 쓰고, start 직전에 runId:null 기록으로 바꾼다', async () => {
    const s = setup()
    s.hermes.start.mockRejectedValue(new Error('conn reset'))
    await expect(runOnce(s.deps)).rejects.toThrow('conn reset')
    const writes = (s.state.write as jest.Mock).mock.calls.map((c) => c[0] as ActiveRun)
    expect(writes[0]).toMatchObject({ turnId: 't1', phase: 'pre-start' })
    expect(writes[1].phase).toBeUndefined() // 기존 runId:null 기록으로 교체
    expect(s.stored()).toMatchObject({ turnId: 't1', runId: null })
  })

  it('pre-start 기록 복구 → start 0회, 실패 제출 + runEnded({uncertain:false}), 기록 삭제', async () => {
    const s = setup({ state: { ...lost, phase: 'pre-start' } })
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.hermes.start).not.toHaveBeenCalled()
    expect(s.hermes.status).not.toHaveBeenCalled()
    expect(s.workdeck.submit).toHaveBeenCalledWith('old', { ok: false, error: expect.any(String) })
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('old', { uncertain: false })
    expect(s.state.clear).toHaveBeenCalled()
    expect(s.workdeck.claim).not.toHaveBeenCalled()
  })

  it('claim 직후 시작 전 취소로 끝나도 pre-start 기록은 runEnded 성공 뒤 지워진다', async () => {
    const s = setup()
    s.workdeck.turnStatus.mockResolvedValue('FAILED')
    await runOnce(s.deps)
    expect(s.state.clear).toHaveBeenCalledTimes(1)
    expect(s.stored()).toBeNull()
  })

  it('S1: 복구 중 status 404 → stop 이 not_active 면 종료로 처리', async () => {
    const s = setup({ state: { ...lost, runId: 'run_old' } })
    s.hermes.status.mockRejectedValue(new HermesRunNotFoundError('hermes status 404'))
    s.hermes.stop.mockResolvedValue('not_active')
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.hermes.stop).toHaveBeenCalledWith('run_old')
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('old', { uncertain: false })
  })

  it('S1: 복구 중 status 404 인데 stop 은 받아들여짐 → 종료 확정 불가, uncertain 으로 막는다', async () => {
    const s = setup({ state: { ...lost, runId: 'run_old' } })
    s.hermes.status.mockRejectedValue(new HermesRunNotFoundError('hermes status 404'))
    s.hermes.stop.mockResolvedValue('stopped')
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.workdeck.submit).toHaveBeenCalledWith('old', { ok: false, error: expect.any(String) })
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('old', { uncertain: true })
  })

  it('S1: 낡은 running 상태 + stop not_active(409) → 종료로 처리(uncertain 아님)', async () => {
    const s = setup({ state: { ...lost, runId: 'run_old' } })
    s.hermes.status.mockResolvedValue({ state: 'running' })
    s.hermes.stop.mockResolvedValue('not_active')
    await runOnce(s.deps)
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('old', { uncertain: false })
  })

  it('N1: run-ended 4xx 는 "사람 확인 필요" 로 따로 로그', async () => {
    const s = setup()
    s.workdeck.runEnded.mockRejectedValue(new WorkdeckHttpError(403, 'runEnded 403'))
    await runOnce(s.deps)
    const logs = (s.deps.log as jest.Mock).mock.calls.map((c) => String(c[0]))
    expect(logs.filter((l) => /사람 확인 필요/.test(l))).toHaveLength(3)
    s.workdeck.runEnded.mockRejectedValue(new Error('net'))
    ;(s.deps.log as jest.Mock).mockClear()
    await runOnce(s.deps)
    expect(
      (s.deps.log as jest.Mock).mock.calls.some((c) => /사람 확인 필요/.test(String(c[0])))
    ).toBe(false)
  })

  it('N2: stop 뒤 종료가 오래 안 확인되면 5분마다 "stop 후 종료 대기" 로그', async () => {
    const s = setup()
    s.deps.pollMs = 60_000 // 폴링 한 번에 가상 시계 1분
    s.workdeck.turnStatus.mockResolvedValueOnce('RUNNING').mockResolvedValue('FAILED')
    let polls = 0
    s.hermes.status.mockImplementation(async () => {
      polls++
      return polls < 14 ? { state: 'running' as const } : { state: 'cancelled' as const }
    })
    await runOnce(s.deps)
    const waits = (s.deps.log as jest.Mock).mock.calls.filter((c) =>
      /stop 후 종료 대기/.test(String(c[0]))
    )
    expect(waits.length).toBeGreaterThanOrEqual(2)
  })
})

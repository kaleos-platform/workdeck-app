/** @jest-environment node */
import { runLoop, runOnce, type Deps } from '../index'
import {
  HermesRejectedError,
  HermesRunNotFoundError,
  HermesUnreachableError,
  type HermesClient,
} from '../hermes-client'
import type { ActiveRun, RunState } from '../run-state'
import {
  WorkdeckHttpError,
  type ApprovalReport,
  type ClaimedTurn,
  type WorkdeckClient,
} from '../workdeck-client'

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
    approve: jest.fn<ReturnType<HermesClient['approve']>, [string, 'once' | 'deny', string]>(
      async () => 'ok'
    ),
  } satisfies HermesClient
  const workdeck = {
    claim: jest.fn(async (): Promise<ClaimedTurn | null> => turn()),
    file: jest.fn(async () => ({ mediaType: 'image/png', base64: 'AAA' })),
    submit: jest.fn(async () => undefined),
    turnStatus: jest.fn<Promise<string>, [string]>(async () => 'RUNNING'),
    runEnded: jest.fn<Promise<void>, [string, { uncertain: boolean }]>(async () => undefined),
    reportApproval: jest.fn<ReturnType<WorkdeckClient['reportApproval']>, [string, ApprovalReport]>(
      async () => ({ relay: true })
    ),
    turnApproval: jest.fn<ReturnType<WorkdeckClient['turnApproval']>, [string]>(async () => null),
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

describe('Hermes 명령 승인 중계(approvalRelay)', () => {
  const KEY = 'a'.repeat(32)
  const KEY2 = 'b'.repeat(32)
  const waiting = (key: string | null = KEY) => ({
    state: 'running' as const,
    approval: {
      requestId: key ?? undefined,
      command: 'echo `id` && ls',
      description: 'Notion 쓰기',
    },
  })
  const running = { state: 'running' as const }
  const done = { state: 'completed' as const, output: 'answer' }
  /** 주어진 순서로 status 를 돌려주고 마지막 값을 반복한다. */
  const sequence = (s: ReturnType<typeof setup>, ...seq: Array<Record<string, unknown>>) => {
    let i = 0
    s.hermes.status.mockImplementation(async () => seq[Math.min(i++, seq.length - 1)] as never)
  }
  const relaySetup = () => {
    const s = setup()
    s.deps.approvalRelay = true
    return s
  }
  const calls = (s: ReturnType<typeof setup>, event: string) =>
    s.workdeck.reportApproval.mock.calls.filter((c) => c[1].event === event)

  it('env 없으면(approvalRelay 꺼짐) 승인 대기를 봐도 아무것도 하지 않는다', async () => {
    const s = setup()
    sequence(s, waiting(), waiting(), done)
    await runOnce(s.deps)
    expect(s.workdeck.reportApproval).not.toHaveBeenCalled()
    expect(s.hermes.approve).not.toHaveBeenCalled()
  })

  it('승인 대기 → requested 1회(명령 원문 그대로) → 결정 once → approve 1회 → resolved applied', async () => {
    const s = relaySetup()
    sequence(s, waiting(), waiting(), waiting(), waiting(), done)
    s.workdeck.turnApproval.mockResolvedValue({ key: KEY, decision: 'once' })
    expect(await runOnce(s.deps)).toBe('worked')
    expect(calls(s, 'requested')).toHaveLength(1)
    expect(calls(s, 'requested')[0]).toEqual([
      't1',
      { event: 'requested', key: KEY, description: 'Notion 쓰기', command: 'echo `id` && ls' },
    ])
    expect(s.hermes.approve).toHaveBeenCalledTimes(1)
    expect(s.hermes.approve).toHaveBeenCalledWith('run_1', 'once', KEY)
    expect(calls(s, 'resolved')).toEqual([
      ['t1', { event: 'resolved', key: KEY, outcome: 'applied' }],
    ])
    expect(s.workdeck.submit).toHaveBeenCalledWith('t1', { ok: true, text: 'answer' })
    expect(s.workdeck.runEnded).toHaveBeenCalled()
  })

  it('approve 전에 run-state 에 approvalPending 을 남기고, 결과는 approvalReport 로 바꿔 쓴다', async () => {
    const s = relaySetup()
    sequence(s, waiting(), waiting(), waiting(), done)
    s.workdeck.turnApproval.mockResolvedValue({ key: KEY, decision: 'deny' })
    const seen: Array<ActiveRun> = []
    s.hermes.approve.mockImplementation(async () => {
      seen.push(s.stored() as ActiveRun)
      return 'ok'
    })
    await runOnce(s.deps)
    expect(seen[0].approvalPending).toEqual({ key: KEY, choice: 'deny' })
    const writes = (s.state.write as jest.Mock).mock.calls.map((c) => c[0] as ActiveRun)
    expect(writes.some((w) => w.approvalReport?.outcome === 'applied')).toBe(true)
  })

  it('request_id 가 없거나 형식이 틀리면 중계하지 않는다', async () => {
    for (const bad of [null, 'XYZ']) {
      const s = relaySetup()
      sequence(s, waiting(bad), waiting(bad), done)
      await runOnce(s.deps)
      expect(s.workdeck.reportApproval).not.toHaveBeenCalled()
      expect(s.hermes.approve).not.toHaveBeenCalled()
    }
  })

  it('서버가 relay:false(카드 없음)면 더 보내지 않고 approve 도 안 한다', async () => {
    const s = relaySetup()
    s.workdeck.reportApproval.mockResolvedValue({ relay: false })
    s.workdeck.turnApproval.mockResolvedValue({ key: KEY, decision: 'once' })
    sequence(s, waiting(), waiting(), waiting(), done)
    await runOnce(s.deps)
    expect(calls(s, 'requested')).toHaveLength(1)
    expect(s.hermes.approve).not.toHaveBeenCalled()
  })

  it('requested 가 400(명령 2,500자 초과 등)이면 중계 포기 — 재시도 없음', async () => {
    const s = relaySetup()
    s.workdeck.reportApproval.mockRejectedValue(new WorkdeckHttpError(400, 'approval 400'))
    sequence(s, waiting(), waiting(), waiting(), done)
    await runOnce(s.deps)
    expect(calls(s, 'requested')).toHaveLength(1)
    expect(s.hermes.approve).not.toHaveBeenCalled()
  })

  it('requested 가 5xx 면 다음 poll 에 다시 보낸다', async () => {
    const s = relaySetup()
    s.workdeck.reportApproval
      .mockRejectedValueOnce(new WorkdeckHttpError(503, 'approval 503'))
      .mockResolvedValue({ relay: true })
    sequence(s, waiting(), waiting(), waiting(), done)
    await runOnce(s.deps)
    expect(calls(s, 'requested')).toHaveLength(2)
  })

  it('Hermes 409(not_pending) → resolved not_pending', async () => {
    const s = relaySetup()
    s.hermes.approve.mockResolvedValue('not_pending')
    s.workdeck.turnApproval.mockResolvedValue({ key: KEY, decision: 'once' })
    sequence(s, waiting(), waiting(), waiting(), done)
    await runOnce(s.deps)
    expect(calls(s, 'resolved')[0][1]).toEqual({
      event: 'resolved',
      key: KEY,
      outcome: 'not_pending',
    })
  })

  it('결정을 읽은 뒤 턴이 취소됐으면 approve 를 부르지 않는다', async () => {
    const s = relaySetup()
    s.workdeck.turnApproval.mockImplementation(async () => {
      s.workdeck.turnStatus.mockResolvedValue('FAILED') // 결정 읽은 직후 카드 취소
      return { key: KEY, decision: 'once' }
    })
    let i = 0
    s.hermes.status.mockImplementation(async () => {
      i++
      return (i <= 6 ? waiting() : { state: 'cancelled' as const }) as never
    })
    await runOnce(s.deps)
    expect(s.hermes.approve).not.toHaveBeenCalled()
    expect(s.hermes.stop).toHaveBeenCalled() // 기존 취소 흐름 그대로
  })

  it('approve 가 네트워크 오류면 outcome unknown 으로 보고한다(재호출 없음)', async () => {
    const s = relaySetup()
    s.hermes.approve.mockRejectedValue(new HermesUnreachableError('reset'))
    s.workdeck.turnApproval.mockResolvedValue({ key: KEY, decision: 'once' })
    sequence(s, waiting(), waiting(), waiting(), waiting(), done)
    await runOnce(s.deps)
    expect(s.hermes.approve).toHaveBeenCalledTimes(1)
    expect(calls(s, 'resolved')[0][1]).toEqual({ event: 'resolved', key: KEY, outcome: 'unknown' })
  })

  it('결정 없이 승인 대기가 끝나면(시간 초과) resolved expired', async () => {
    const s = relaySetup()
    sequence(s, waiting(), waiting(), running, done)
    await runOnce(s.deps)
    expect(calls(s, 'resolved')).toEqual([
      ['t1', { event: 'resolved', key: KEY, outcome: 'expired' }],
    ])
    expect(s.hermes.approve).not.toHaveBeenCalled()
  })

  it('resolved 보고 실패 → 기록에 남기고 다음 poll 에 재시도, 성공하면 기록에서 지운다', async () => {
    const s = relaySetup()
    s.workdeck.turnApproval.mockResolvedValue({ key: KEY, decision: 'once' })
    s.workdeck.reportApproval.mockImplementation(async (_t, b) => {
      if (b.event === 'resolved' && calls(s, 'resolved').length === 1)
        throw new WorkdeckHttpError(503, 'approval 503')
      return { relay: true }
    })
    sequence(s, waiting(), waiting(), waiting(), running, running, done)
    await runOnce(s.deps)
    expect(calls(s, 'resolved').length).toBeGreaterThanOrEqual(2)
    const writes = (s.state.write as jest.Mock).mock.calls.map((c) => c[0] as ActiveRun)
    expect(writes.some((w) => w.approvalReport)).toBe(true)
    expect(s.hermes.approve).toHaveBeenCalledTimes(1)
    expect(s.stored()).toBeNull()
  })

  it('보고를 못 한 채 종료하면 finishRun 이 state 를 지우지 않고 다음 claim 을 막은 채 보고를 먼저 재시도한다', async () => {
    const s = relaySetup()
    s.workdeck.turnApproval.mockResolvedValue({ key: KEY, decision: 'once' })
    let failResolved = true
    s.workdeck.reportApproval.mockImplementation(async (_t, b) => {
      if (b.event === 'resolved' && failResolved) throw new WorkdeckHttpError(503, 'x')
      return { relay: true }
    })
    sequence(s, waiting(), waiting(), waiting(), done)
    expect(await runOnce(s.deps)).toBe('blocked')
    expect(s.workdeck.runEnded).not.toHaveBeenCalled()
    expect(s.state.clear).not.toHaveBeenCalled()
    expect(s.stored()).toMatchObject({
      endPending: { uncertain: false },
      approvalReport: { key: KEY, outcome: 'applied' },
    })
    s.workdeck.claim.mockClear()
    failResolved = false
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.workdeck.claim).not.toHaveBeenCalled()
    expect(s.workdeck.runEnded).toHaveBeenCalledWith('t1', { uncertain: false })
    expect(s.stored()).toBeNull()
  })

  it('종료된 턴의 resolved 가 영구 4xx 면 기록을 버리고 다음 작업으로 간다', async () => {
    const s = relaySetup()
    s.workdeck.turnApproval.mockResolvedValue({ key: KEY, decision: 'once' })
    s.workdeck.reportApproval.mockImplementation(async (_t, b) => {
      if (b.event === 'resolved') throw new WorkdeckHttpError(404, 'approval 404')
      return { relay: true }
    })
    sequence(s, waiting(), waiting(), waiting(), done)
    expect(await runOnce(s.deps)).toBe('worked')
    expect(s.workdeck.runEnded).toHaveBeenCalled()
    expect(s.stored()).toBeNull()
  })

  it('approve 직후 재시작: approvalPending 만 있으면 approve 를 다시 부르지 않고 unknown 으로 보고', async () => {
    const rec: ActiveRun = {
      turnId: 't1',
      idempotencyKey: 't1',
      runId: 'run_1',
      start: { sessionId: 'turn:t1', prompt: 'hello', images: [] },
      approvalPending: { key: KEY, choice: 'once' },
    }
    const s = setup({ state: rec })
    s.hermes.status.mockResolvedValue({ state: 'completed', output: 'x' })
    await runOnce(s.deps)
    expect(s.hermes.approve).not.toHaveBeenCalled()
    expect(s.workdeck.reportApproval).toHaveBeenCalledWith('t1', {
      event: 'resolved',
      key: KEY,
      outcome: 'unknown',
    })
  })

  it('재시작: approvalReport 가 있으면 그대로 재전송한다(보고 실패면 claim 없이 blocked)', async () => {
    const rec: ActiveRun = {
      turnId: 't1',
      idempotencyKey: 't1',
      runId: 'run_1',
      start: { sessionId: 'turn:t1', prompt: 'hello', images: [] },
      approvalReport: { key: KEY, outcome: 'applied' },
    }
    const s = setup({ state: rec })
    s.workdeck.reportApproval.mockRejectedValueOnce(new WorkdeckHttpError(503, 'x'))
    expect(await runOnce(s.deps)).toBe('blocked')
    expect(s.workdeck.claim).not.toHaveBeenCalled()
    s.hermes.status.mockResolvedValue({ state: 'completed', output: 'x' })
    await runOnce(s.deps)
    expect(s.workdeck.reportApproval).toHaveBeenLastCalledWith('t1', {
      event: 'resolved',
      key: KEY,
      outcome: 'applied',
    })
  })

  it('연속 승인: 이전 resolved 가 확정되기 전에는 새 requested 를 보내지 않는다', async () => {
    const s = relaySetup()
    s.workdeck.turnApproval.mockResolvedValue({ key: KEY, decision: 'once' })
    const resolvedOk = false
    s.workdeck.reportApproval.mockImplementation(async (_t, b) => {
      if (b.event === 'resolved' && !resolvedOk) throw new WorkdeckHttpError(503, 'x')
      return { relay: true }
    })
    sequence(s, waiting(KEY), waiting(KEY), waiting(KEY), waiting(KEY2), waiting(KEY2), done)
    s.workdeck.reportApproval.mockImplementationOnce(async () => ({ relay: true })) // 첫 requested
    // 두 번째 requested(KEY2) 직전까지 resolved 가 계속 실패하므로 requested 는 KEY 한 번뿐이어야 한다.
    await runOnce(s.deps)
    expect(calls(s, 'requested').map((c) => (c[1] as { key: string }).key)).toEqual([KEY])
  })
})

describe('승인 결과 보고 장애 중 복구', () => {
  it.each(['approvalReport', 'approvalPending'] as const)(
    '%s가 남아도 실행 중 run부터 중단한다',
    async (field) => {
      const rec: ActiveRun = {
        turnId: 't1',
        idempotencyKey: 't1',
        runId: 'run_1',
        start: { sessionId: 'turn:t1', prompt: 'hello', images: [] },
        ...(field === 'approvalReport'
          ? { approvalReport: { key: 'a'.repeat(32), outcome: 'applied' as const } }
          : { approvalPending: { key: 'a'.repeat(32), choice: 'once' as const } }),
      }
      const s = setup({ state: rec })
      s.hermes.status.mockResolvedValue({ state: 'running' })
      s.workdeck.reportApproval.mockRejectedValue(new WorkdeckHttpError(503, 'unavailable'))
      expect(await runOnce(s.deps)).toBe('blocked')
      expect(s.hermes.stop).toHaveBeenCalledWith('run_1')
      expect(s.hermes.approve).not.toHaveBeenCalled()
      expect(s.workdeck.claim).not.toHaveBeenCalled()
      expect(s.state.clear).not.toHaveBeenCalled()
      expect(s.stored()?.approvalReport).toEqual({
        key: 'a'.repeat(32),
        outcome: field === 'approvalReport' ? 'applied' : 'unknown',
      })
      s.hermes.status.mockResolvedValue({ state: 'completed', output: 'x' })
      expect(await runOnce(s.deps)).toBe('blocked')
      expect(s.workdeck.runEnded).not.toHaveBeenCalled()
      expect(s.stored()?.endPending).toEqual({ uncertain: false })
      s.workdeck.reportApproval.mockResolvedValue({ relay: true })
      expect(await runOnce(s.deps)).toBe('worked')
      expect(s.workdeck.runEnded).toHaveBeenCalledWith('t1', { uncertain: false })
      expect(s.stored()).toBeNull()
    }
  )
})

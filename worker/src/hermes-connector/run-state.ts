import fs from 'node:fs'
import path from 'node:path'

/**
 * 진행 중 run 기록. start 요청 전에 runId:null 로 먼저 쓰고 run_id 를 받으면 채운다.
 * start 입력을 함께 저장하는 이유: runId 를 모른 채 죽었을 때 같은 키·같은 본문으로 재전송해야
 * Hermes 가 같은 run 으로 돌려준다(본문이 다르면 409).
 */
export interface ActiveRun {
  turnId: string
  idempotencyKey: string
  runId: string | null
  start: { sessionId: string; prompt: string; images: Array<{ mediaType: string; base64: string }> }
  /** run 종료는 확인됐고 서버에 칸 해제(run-ended)만 못 알린 상태. 있으면 claim 하지 않고 이것만 다시 보낸다. */
  /** 'pre-start' = claim 직후·start 전 기록. run 이 없음이 보장된다(복구 시 새 run 없이 실패 제출 + 칸 해제). */
  phase?: 'pre-start'
  endPending?: { uncertain: boolean }
  /** approve 호출 직전 기록. 호출 뒤 죽었다면 결과를 모른다 — 재시작 시 approve 를 다시 부르지 않고 unknown 으로 보고한다. */
  approvalPending?: { key: string; choice: 'once' | 'deny' }
  /** 서버에 아직 못 알린 승인 적용 결과. 2xx 를 받을 때까지 재시도한다. */
  approvalReport?: { key: string; outcome: 'applied' | 'not_pending' | 'expired' | 'unknown' }
}

export interface RunState {
  read(): ActiveRun | null
  write(r: ActiveRun): void
  clear(): void
}

export function createRunState(dir: string): RunState {
  const file = path.join(dir, 'active-run.json')
  return {
    read() {
      if (!fs.existsSync(file)) return null
      // 읽지 못하는 파일은 던진다 — 모르는 채로 다음 작업을 받지 않는다.
      return JSON.parse(fs.readFileSync(file, 'utf8')) as ActiveRun
    },
    write(r) {
      const tmp = `${file}.tmp`
      const fd = fs.openSync(tmp, 'w', 0o600)
      try {
        fs.writeSync(fd, JSON.stringify(r))
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, file)
      // rename 자체도 디렉터리 항목이라 디렉터리를 fsync 해야 전원 손실 뒤에도 남는다.
      const dfd = fs.openSync(dir, 'r')
      try {
        fs.fsyncSync(dfd)
      } finally {
        fs.closeSync(dfd)
      }
    },
    clear() {
      fs.rmSync(file, { force: true })
      fs.rmSync(`${file}.tmp`, { force: true })
    },
  }
}

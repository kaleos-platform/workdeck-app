/** @jest-environment node */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRunState, type ActiveRun } from '../run-state'

const rec: ActiveRun = {
  turnId: 't1',
  idempotencyKey: 't1',
  runId: null,
  start: { sessionId: 'turn:t1', prompt: 'p', images: [] },
}

describe('run-state', () => {
  it('write/read 왕복, clear 는 파일과 .tmp 를 모두 지운다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-'))
    const st = createRunState(dir)
    expect(st.read()).toBeNull()
    st.write(rec)
    expect(st.read()).toEqual(rec)
    fs.writeFileSync(path.join(dir, 'active-run.json.tmp'), 'junk')
    st.clear()
    expect(fs.readdirSync(dir)).toEqual([])
  })
  it('읽을 수 없는 파일은 던진다(모르는 채로 claim 하지 않음)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-'))
    fs.writeFileSync(path.join(dir, 'active-run.json'), '{broken')
    expect(() => createRunState(dir).read()).toThrow()
  })
})

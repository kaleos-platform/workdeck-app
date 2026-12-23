/**
 * Worker 진입점 — 크론 스케줄러
 * 매 분 DB 수집 스케줄을 확인하여 시각 일치 시 수집을 실행한다.
 * 매 정시에 분석 스케줄을 확인하고 조건 충족 시 자동 분석을 트리거한다.
 */
import 'dotenv/config'
import { sentryReady } from './sentry.js' // dotenv 다음, 다른 모듈보다 먼저
import cron from 'node-cron'
import { runCollection } from './orchestrator.js'
import { checkAndRunCollection } from './collection-scheduler.js'
import { checkAndRunAnalysis } from './analysis-scheduler.js'
import { startManualPoller } from './manual-poller.js'
import { startAnalysisPoller } from './analysis-poller.js'
import { startWorkerHeartbeat } from './heartbeat.js'
import { startBackfillPoller } from './backfill-poller.js'
import { startCoupangWritePoller } from './coupang-write-poller.js'
import { pruneScreenshots } from './screenshot-retention.js'
import { runNaverNbaesongSync } from './naver-nbaesong-runner.js'
import { runChannelOrders } from './channel-orders/runner.js'
import { sleep } from './naver-commerce.js'

// playwright-extra 의 puppeteer 호환 shim 은 브라우저/페이지가 먼저 닫히면
// cdpSession.send 를 await 되지 않는 promise 에서 던진다. Node 기본 정책상 이 unhandled
// rejection 이 uncaughtException 으로 승격돼 워커 프로세스가 통째로 죽는다 —
// 2026-08-27 09시 수집이 이렇게 사망했다(판매분석 엑셀 다운로드 중 크래시 →
// 재고현황·판매분석 업로드 통째 유실, launchd 가 재시작했지만 그 회차는 복구 불가).
// 개별 수집은 각자 try/catch 로 실패 처리되므로 프로세스는 살려 둔다.
// uncaughtException 은 일부러 잡지 않는다 — 손상된 상태로 계속 도는 게 더 위험하고,
// 그 경우는 launchd 재시작이 옳다.
process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? `${reason.message}\n${reason.stack}` : String(reason)
  console.error(`[worker] unhandledRejection — 프로세스 유지: ${msg}`)
})

await sentryReady

console.log('=== Workdeck Worker 시작 ===')
console.log(`API URL: ${process.env.WORKDECK_API_URL}`)
console.log(`수집 스케줄: DB 기반 (매 분 체크)`)
console.log(`분석 스케줄 체크: 매 정시`)
console.log(`Headless: ${process.env.HEADLESS !== 'false'}`)

// 크론 스케줄 등록 — 데이터 수집 (매 분 DB 스케줄 확인)
cron.schedule(
  '* * * * *',
  async () => {
    try {
      await checkAndRunCollection(runCollection)
    } catch (error) {
      console.error(`[${new Date().toISOString()}] 수집 스케줄 체크 실패:`, error)
    }
  },
  { timezone: 'Asia/Seoul' }
)

// 크론 스케줄 등록 — 분석 자동 스케줄 체크 (매 정시)
cron.schedule(
  '0 * * * *',
  async () => {
    console.log(`\n[${new Date().toISOString()}] 분석 스케줄 체크 시작`)
    try {
      await checkAndRunAnalysis()
      console.log(`[${new Date().toISOString()}] 분석 스케줄 체크 완료`)
    } catch (error) {
      console.error(`[${new Date().toISOString()}] 분석 스케줄 체크 실패:`, error)
    }
  },
  { timezone: 'Asia/Seoul' }
)

// 수동 수집 폴링 시작
startManualPoller()

// 분석 폴링 시작
startAnalysisPoller()

// Heartbeat — Vercel cron이 다운 감지에 사용
startWorkerHeartbeat()

// 콜드스타트 백필 잡 폴링 시작
startBackfillPoller()

// 쿠팡 쓰기 잡(가격 변경·상품 동기화) 폴링 시작
startCoupangWritePoller()

// 진단용 스크린샷 보존 정리 — 기동 시 1회 + 매일 04:00 KST(수집 09:00 과 겹치지 않게)
pruneScreenshots()
cron.schedule('0 4 * * *', pruneScreenshots, { timezone: 'Asia/Seoul' })

// 스마트스토어 N배송 판매 수집 — 매시 20분. 네이버 호출은 IP 가 등록된 이 워커에서만 한다.
// naverBusy — N배송과 네이버 채널 주문 관측이 같은 호출 한도를 쓰므로 한 번에 하나만 돈다.
let naverBusy = false
cron.schedule(
  '20 * * * *',
  async () => {
    if (naverBusy) return
    naverBusy = true
    try {
      const r = await runNaverNbaesongSync()
      console.log(
        `[${new Date().toISOString()}] N배송 수집 완료: stores=${r.stores} days=${r.days} failed=${r.failed} planFailed=${r.planFailed}`
      )
    } catch (error) {
      console.error(
        `[${new Date().toISOString()}] N배송 수집 실패:`,
        error instanceof Error ? error.message : error
      )
    } finally {
      naverBusy = false
    }
  },
  { timezone: 'Asia/Seoul' }
)

// 채널 주문 관측(네이버·쿠팡, 읽기 전용) — 증분 :05·:35, 대사(09·18시) 전 일일 증분+전수 08:30·17:30,
// 쿠팡 미종결 재조회 08:10·17:10(8일 증분 창 밖 미종결 주문 + 관측에서 사라진 최근 미종결 주문, 전체 14분 예산 — 17:10 은 18시 대사 전).
let coupangOrdersBusy = false
async function runOrdersGuarded(mode: 'OBSERVE' | 'DAILY' | 'REFRESH') {
  const label = mode === 'DAILY' ? '일일' : mode === 'REFRESH' ? '미종결 재조회' : '증분'
  const coupang = async () => {
    // 일일 실행은 앞선 쿠팡 작업(재조회 등)이 끝나길 1분 간격으로 기다리되 :50 이후엔 시작하지 않는다 — 전수가 빠지면 대사가 판정 불가.
    while (coupangOrdersBusy) {
      if (mode !== 'DAILY' || new Date().getMinutes() >= 50) return
      await sleep(60_000)
    }
    coupangOrdersBusy = true
    try {
      console.log(
        `[${new Date().toISOString()}] 쿠팡 주문 관측(${label}):`,
        await runChannelOrders(mode, 'coupang')
      )
    } catch (error) {
      console.error(`쿠팡 주문 관측 실패:`, error instanceof Error ? error.message : error)
    } finally {
      coupangOrdersBusy = false
    }
  }
  const naver = async () => {
    // 일일 실행은 N배송이 끝나길 1분 간격으로 기다리되 :50 이후엔 시작하지 않는다(대사 전에 끝나야 의미가 있다).
    while (naverBusy) {
      if (mode !== 'DAILY' || new Date().getMinutes() >= 50) {
        console.log(
          `[${new Date().toISOString()}] 네이버 주문 관측(${label}) 건너뜀: 다른 네이버 작업 중`
        )
        return
      }
      await sleep(60_000)
    }
    naverBusy = true
    try {
      console.log(
        `[${new Date().toISOString()}] 네이버 주문 관측(${label}):`,
        await runChannelOrders(mode, 'naver')
      )
    } catch (error) {
      console.error(`네이버 주문 관측 실패:`, error instanceof Error ? error.message : error)
    } finally {
      naverBusy = false
    }
  }
  await Promise.all(mode === 'REFRESH' ? [coupang()] : [coupang(), naver()])
}
cron.schedule('5,35 * * * *', () => runOrdersGuarded('OBSERVE'), { timezone: 'Asia/Seoul' })
cron.schedule('30 8,17 * * *', () => runOrdersGuarded('DAILY'), { timezone: 'Asia/Seoul' })
cron.schedule('10 8,17 * * *', () => runOrdersGuarded('REFRESH'), { timezone: 'Asia/Seoul' })

console.log('크론 스케줄러 + 수동 수집 폴링 대기 중...\n')

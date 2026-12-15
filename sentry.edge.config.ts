import * as Sentry from '@sentry/nextjs'
import { IGNORE_ERRORS, scrubBreadcrumb, scrubEvent, scrubTransaction } from '@/lib/sentry/scrub'

const sentryEnvironment = process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? 'development'
const isProduction = sentryEnvironment === 'production'

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  enabled: Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN),
  environment: sentryEnvironment,

  tracesSampleRate: isProduction ? 0.05 : 0,
  debug: false,
  sendDefaultPii: false,
  beforeSend: scrubEvent,
  beforeSendTransaction: scrubTransaction,
  beforeBreadcrumb: scrubBreadcrumb,
  ignoreErrors: IGNORE_ERRORS,
  // console.error 라벨 이벤트에 호출 위치 스택을 남겨 자동 분석이 위치를 찾게 한다(value 는 scrubEvent 가 라벨만 남김)
  attachStacktrace: true,
})

/* Workdeck 문의 폼 삽입 스크립트 — <script src=".../inquiry/embed.js" data-form="<uuid>" data-source="<출처>"></script> */
;(function () {
  var script =
    document.currentScript ||
    (function () {
      var all = document.querySelectorAll('script[data-form]')
      return all[all.length - 1]
    })()
  if (!script) return

  var formId = script.getAttribute('data-form')
  if (!formId || !/^[A-Za-z0-9-]{8,64}$/.test(formId)) return
  var source = script.getAttribute('data-source')

  var origin
  try {
    origin = new URL(script.src).origin
  } catch (e) {
    return
  }

  var url = origin + '/f/' + encodeURIComponent(formId) + '?embed=1'
  if (source && /^[A-Za-z0-9_]{1,32}$/.test(source)) url += '&source=' + source

  function makeIframe(launcher) {
    var f = document.createElement('iframe')
    f.src = launcher ? url + '&launcher=1' : url
    f.title = '문의하기'
    f.setAttribute('loading', 'lazy')
    return f
  }

  // 메시지는 이 iframe 이 앱 오리진에서 보낸 것만 받는다.
  function fromPanel(event, f) {
    return event.source === f.contentWindow && event.origin === origin
  }

  var queued = window.WorkdeckInquiry && window.WorkdeckInquiry.q
  var identity = null
  var identityId = 0
  var rejectedTokens = []
  var ready = false
  var expiredCallback = null
  var panel = null
  var setOpen = function (open) {
    isOpen = open
  }
  var isOpen = false
  function sendIdentity() {
    if (panel && ready && identity)
      panel.contentWindow.postMessage(
        { type: 'workdeck-inquiry:identify', token: identity, identityId: identityId },
        origin
      )
  }
  window.WorkdeckInquiry = {
    open: function () {
      setOpen(true)
    },
    close: function () {
      setOpen(false)
    },
    toggle: function () {
      setOpen(!isOpen)
    },
    identify: function (token) {
      if (
        typeof token !== 'string' ||
        !token ||
        token.length > 2048 ||
        token === identity ||
        rejectedTokens.indexOf(token) >= 0
      )
        return
      identity = token
      identityId += 1
      sendIdentity()
    },
    onIdentityExpired: function (cb) {
      if (typeof cb === 'function') expiredCallback = cb
    },
  }
  window.addEventListener('message', function (event) {
    if (!panel || !fromPanel(event, panel) || !event.data) return
    if (event.data.type === 'workdeck-inquiry:ready') {
      ready = true
      sendIdentity()
    }
    if (event.data.type === 'workdeck-inquiry:identity-expired') {
      // ID 없는 구버전 알림은 현재 계정을 무효화하지 않는다.
      if (typeof event.data.identityId !== 'number') {
        if (expiredCallback) expiredCallback()
        return
      }
      if (event.data.identityId !== identityId) {
        sendIdentity()
        return
      }
      // 현재 서명에 대응하는 만료 알림만 처리한다.
      if (identity) rejectedTokens.push(identity)
      identity = null
      if (expiredCallback) expiredCallback()
    }
  })
  function replay() {
    if (!Array.isArray(queued)) return
    queued.forEach(function (call) {
      if (!Array.isArray(call)) return
      var method = call[0]
      if (['open', 'close', 'toggle', 'identify', 'onIdentityExpired'].indexOf(method) >= 0)
        window.WorkdeckInquiry[method].apply(null, call.slice(1))
    })
  }

  function createPanel(launcher) {
    var label = script.getAttribute('data-label')
    if (!label || label.length > 12) label = '문의하기'
    var side = script.getAttribute('data-position') === 'left' ? 'left' : 'right'

    var btn = launcher ? document.createElement('button') : null
    if (btn) {
      btn.type = 'button'
      btn.textContent = label
      btn.setAttribute('aria-label', label)
      btn.setAttribute('aria-expanded', 'false')
      btn.setAttribute('aria-haspopup', 'dialog')
      btn.setAttribute('aria-controls', 'workdeck-inquiry-panel')
      btn.style.cssText =
        'position:fixed;bottom:20px;' +
        side +
        ':20px;z-index:2147483000;margin:0;' +
        'padding:12px 20px;border:0;border-radius:999px;background:#374151;color:#fff;' +
        'font:600 15px/1.2 sans-serif;cursor:pointer;box-shadow:0 4px 12px rgba(0,0,0,.25);'
      document.body.appendChild(btn)
    }
    var layout = function () {
      var full = window.innerWidth < 480
      panel.style.cssText =
        'position:fixed;z-index:2147483000;border:0;background:#fff;pointer-events:auto;' +
        'display:' +
        (isOpen ? 'block' : 'none') +
        ';' +
        (full
          ? 'top:0;left:0;width:100%;height:100%;'
          : 'bottom:' +
            (launcher ? '76' : '20') +
            'px;' +
            side +
            ':20px;width:380px;height:600px;max-height:calc(100% - ' +
            (launcher ? '96' : '40') +
            'px);' +
            'border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.3);')
      if (btn) btn.style.display = isOpen && full ? 'none' : ''
    }
    setOpen = function (open) {
      if (open && !panel) {
        panel = makeIframe(true)
        panel.id = 'workdeck-inquiry-panel'
        document.body.appendChild(panel)
      }
      isOpen = open
      if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false')
      if (panel) layout()
    }
    if (btn)
      btn.addEventListener('click', function () {
        setOpen(!isOpen)
      })
    document.addEventListener('keydown', function (event) {
      if (isOpen && event.key === 'Escape') setOpen(false)
    })
    window.addEventListener('message', function (event) {
      if (!panel || !fromPanel(event, panel)) return
      if (event.data && event.data.type === 'workdeck-inquiry:close') setOpen(false)
    })
    window.addEventListener('resize', function () {
      if (panel) layout()
    })
    if (isOpen) setOpen(true)
    replay()
  }

  var mode = script.getAttribute('data-mode')
  if (mode === 'launcher' || mode === 'api') {
    // head 에서 실행되면 body 가 아직 없다 — DOM 이 준비된 뒤 붙인다.
    if (document.body) createPanel(mode === 'launcher')
    else
      document.addEventListener('DOMContentLoaded', function () {
        createPanel(mode === 'launcher')
      })
    return
  }

  var iframe = makeIframe()
  panel = iframe
  iframe.style.cssText = 'width:100%;border:0;display:block;height:640px;'
  script.parentNode.insertBefore(iframe, script)

  replay()

  // 높이는 숫자 하나만 쓰고 200~5000 으로 자른다.
  window.addEventListener('message', function (event) {
    if (!fromPanel(event, iframe)) return
    var data = event.data
    if (!data || data.type !== 'workdeck-inquiry:height') return
    var height = Number(data.height)
    if (!isFinite(height)) return
    iframe.style.height = Math.min(5000, Math.max(200, Math.ceil(height))) + 'px'
  })
})()

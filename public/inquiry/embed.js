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

  var iframe = document.createElement('iframe')
  iframe.src = url
  iframe.title = '문의하기'
  iframe.setAttribute('loading', 'lazy')
  iframe.style.cssText = 'width:100%;border:0;display:block;height:640px;'
  script.parentNode.insertBefore(iframe, script)

  // 이 iframe 이 보낸 높이 메시지만 받는다. 높이는 숫자 하나만 쓰고 200~5000 으로 자른다.
  window.addEventListener('message', function (event) {
    if (event.source !== iframe.contentWindow) return
    var data = event.data
    if (!data || data.type !== 'workdeck-inquiry:height') return
    var height = Number(data.height)
    if (!isFinite(height)) return
    iframe.style.height = Math.min(5000, Math.max(200, Math.ceil(height))) + 'px'
  })
})()

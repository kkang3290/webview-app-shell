// 三端在启动期限到达后执行相同的只读探测，不依赖业务打包、SDK 加载或热更新确认。
// 函数会序列化到宿主工程中，不能引用模块作用域。
function inspectPage(manual) {
  if (document.visibilityState === 'hidden') return 'hidden'
  if (manual || document.URL === 'about:blank' || document.readyState === 'loading') return 'timeout'
  if (!document.body) return 'blank'

  function visible(rect) {
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 &&
      rect.top < innerHeight && rect.left < innerWidth
  }
  const pending = [document.body]
  const range = document.createRange()
  // 超大 DOM 只给出不确定的结果，不在主线程遍历整棵树。
  let remaining = 2048
  while (pending.length) {
    if (--remaining < 0) return 'inconclusive'
    const node = pending.pop()
    if (node.nodeType === 3 && node.nodeValue.trim()) {
      range.selectNodeContents(node)
      if (visible(range.getBoundingClientRect())) return 'content'
    }
    if (node.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|HEAD)$/.test(node.tagName)) continue
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0' ||
        style.contentVisibility === 'hidden') continue
    if (visible(node.getBoundingClientRect()) &&
        (/^(CANVAS|VIDEO|IFRAME|INPUT|SELECT|BUTTON|TEXTAREA|SVG|PROGRESS)$/i.test(node.tagName) ||
         (node.tagName === 'IMG' && node.naturalWidth > 0) ||
         (style.backgroundImage && style.backgroundImage !== 'none'))) return 'content'
    const children = (node.shadowRoot || node).childNodes
    if (children.length + pending.length > remaining) return 'inconclusive'
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i])
  }
  return 'blank'
}

export function startupProbe(options) {
  if (!options) return ''
  return '(' + inspectPage.toString() + ')(' + (options.readiness === 'manual') + ')'
}

import { shell } from './sdk/index.js'

export { shell }
const en = {
  '应用权限': 'App permissions', '查看权限': 'View permissions', '系统设置': 'System settings',
  '查看已声明的权限。选择一项可检查授权，申请前会先询问。': 'Choose a declared permission. We’ll ask before requesting access.',
  '未声明权限': 'No permissions declared', '允许使用{feature}？': 'Allow access to {feature}?',
  '相机': 'Camera', '位置': 'Location', '麦克风': 'Microphone', '照片': 'Photos', '通知': 'Notifications',
  '已允许': 'Granted', '已拒绝': 'Denied', '可申请': 'Not requested', '不支持': 'Unsupported',
  '后台调度': 'Background jobs', '安排任务': 'Schedule job', '查询进度': 'Check status', '取消任务': 'Cancel job',
  '本地任务最早在 5 秒后执行，实际时间由系统决定。': 'Local job due in 5 seconds. The system determines when it runs.',
  '尚未安排任务': 'No job scheduled', '已安排': 'Scheduled', '已完成': 'Completed', '执行失败': 'Failed',
  '窗口通信': 'Window messaging', '打开辅助窗口': 'Open panel', '发送消息': 'Send message',
  '辅助窗口已连接': 'Panel connected', '辅助窗口已关闭': 'Panel closed',
  '收到第 {n} 次回复': 'Received reply {n}',
  '模拟支付': 'Simulated payment', '核对示例订单': 'Review demo order', '扫演示码': 'Scan demo code',
  '本地演示，不会扣款。': 'Local demo. No money will be transferred.',
  '仅识别内容为 APP-SHELL-DEMO 的二维码。': 'Only QR codes containing APP-SHELL-DEMO are accepted.',
  '请使用演示码。': 'Use the demo code.', '演示商户（不会扣款）': 'Demo merchant (no charge)',
  '模拟支付完成': 'Demo payment complete', '前台任务': 'Foreground task', '设置间隔': 'Set interval',
  '停止任务': 'Stop task', '选择执行间隔': 'Choose interval', '{n} 秒': '{n} seconds',
  '回到前台时继续计数。': 'The counter resumes when the app returns to the foreground.',
  '每 {n} 秒执行，已运行 {count} 次。': 'Every {n} s · {count} runs',
  '断点续传': 'Resumable upload', '上传会话地址': 'Upload session URL', '上传文件': 'File to upload',
  '使用服务端创建的 tus 会话。重启后，请再次填写地址并选择原文件。': 'Use a server-created tus session. After restart, re-enter its URL and select the same file.',
  '开始上传': 'Start upload', '继续上传': 'Resume upload', '上传中': 'Uploading', '上传完成': 'Uploaded',
  '正在校验文件…': 'Checking file…', '仅移除本地记录？': 'Remove local record only?',
  '文件或会话不匹配。': 'File or upload session mismatch.',
  '应用服务': 'App services', '测试安全存储': 'Test secure storage', '刷新配置': 'Refresh config',
  '开启页面监控': 'Start monitoring', '停止页面监控': 'Stop monitoring', '查看性能统计': 'View metrics',
  '测试数据已写入、读回并删除。': 'Test value saved, verified and deleted.',
  '安全存储暂不可用。': 'Secure storage unavailable.', '测试数据校验失败。': 'Test value mismatch.',
  '内置配置': 'Built-in config', '缓存配置': 'Cached config', '远程配置': 'Remote config',
  '已显示浏览器入口': 'Browser enabled', '已隐藏浏览器入口': 'Browser hidden',
  '页面错误': 'Page errors', '请求失败 / 总数': 'Failed / total requests', '请求耗时 P95': 'Request P95',
  '页面加载': 'Page load', '原生崩溃': 'Native crashes', '渲染进程崩溃': 'Renderer crashes',
  '仅统计本机最近记录，未配置上报。': 'Recent local data only. Uploads are off.',
  '消息中心': 'Inbox', '登录体验账号': 'Sign in to demo', '退出账号': 'Sign out',
  '本地演示，留言和账号数据只保存在此设备。': 'Local demo. Notes and account data stay on this device.',
  '留言': 'Note', '保存到待同步': 'Queue note', '立即同步': 'Sync now', '全部已读': 'Read all',
  '待同步 {pending} · 未读 {unread}': '{pending} pending · {unread} unread',
  '请先填写留言。': 'Enter a note first.', '标为已读': 'Mark read',
  '已保存，点击立即同步后可在消息中心查看。': 'Saved. Select Sync now to see your note in the inbox.',
  '已同步到本地消息中心。': 'Synced to the local inbox.', '留言已保留，请联网后重试。': 'Saved. Reconnect and try again.',
  '同步未完成，请稍后重试。': 'Sync incomplete. Try again later.',
  '外壳运行时': 'App Shell', '外观': 'Appearance', '语言': 'Language', '跟随系统': 'System',
  '浅色': 'Light', '深色': 'Dark', '已连接': 'Online', '离线': 'Offline', '网络状态未知': 'Unknown',
  '检测网络中': 'Checking…', '文件管理': 'Files', '前进': 'Forward', '网页地址': 'Web address',
  '应用内打开': 'Open in app', '设备功能': 'Device', '拍照': 'Camera', '选图': 'Choose photo',
  '扫码': 'Scan', '定位一次': 'Locate once', '生物识别': 'Biometrics', '操作文本': 'Text',
  '已选图片': 'Selected image', '来自 App Shell 的问候': 'Hello from App Shell',
  '复制文本': 'Copy', '粘贴文本': 'Paste', '分享文本': 'Share text', '分享图片': 'Share image',
  '点击按钮后才会调用对应功能。': 'Choose a feature to try it.', '运行信息': 'Runtime',
  '检查应用升级': 'Check for app updates', '前往升级': 'Get update', '重新检测': 'Refresh',
  '查看启动诊断': 'Startup diagnostics', '查看版本历史': 'Web version history', '回滚版本': 'Roll back',
  '回到 {version} 并重新加载页面？': 'Return to {version} and reload?',
  '返回': 'Back', '下载到应用私有目录': 'Download to private storage', '文件地址': 'File URL',
  '支持跨域读取的 HTTPS 地址': 'HTTPS URL with CORS for foreground downloads',
  '保存为': 'Save as', '前台下载': 'Download', '后台下载': 'Background download',
  '取消下载': 'Cancel download', '创建本地示例': 'Create sample file',
  '前台下载上限 10 MiB。大文件请使用后台下载。': 'Foreground downloads are limited to 10 MiB. Use background downloads for larger files.',
  '后台任务': 'Background tasks', '已保存的文件': 'Saved files', '暂无文件': 'No files yet',
  '重命名': 'Rename', '预览': 'Preview', '删除': 'Delete', '新的文件名': 'New file name',
  '删除 {name}？': 'Delete {name}?', '覆盖 {name}？': 'Replace {name}?',
  '已删除。': 'Deleted.', '已重命名。': 'Renamed.', '已保存 {name}': 'Saved {name}',
  '已取消。': 'Cancelled.', '等待网络或服务器响应…': 'Waiting for the network or server…',
  'App Shell 本地文件示例': 'App Shell sample file', '已接收': 'Received',
  '网络断开，等待重连…': 'Offline. Waiting to reconnect…', '网络已恢复，正在等待下载…': 'Online. Waiting for download…',
  '正在等待设备响应…': 'Waiting for device…', '已复制文本。': 'Copied.', '已粘贴到输入框。': 'Pasted.',
  '剪贴板没有可读文本。': 'The clipboard has no readable text.', '已打开系统分享面板。': 'Share sheet opened.',
  '本机未开启可用的生物识别方式。': 'Biometrics are unavailable.', '确认本机用户身份': 'Verify device owner',
  '已通过本机验证。': 'Verified.', '纬度 {lat}，经度 {lon}，精度约 {m} 米': 'Latitude {lat}, longitude {lon}, accuracy ≈ {m} m',
  '等待中': 'Queued', '下载中': 'Downloading', '已暂停': 'Paused', '下载完成': 'Completed',
  '下载失败': 'Failed', '已取消': 'Cancelled', '暂停': 'Pause', '继续': 'Resume', '取消': 'Cancel',
  '移除记录': 'Remove record', '正在检查…': 'Checking…', '当前已是最新版本': 'Up to date',
  '有新版本': 'Update available', '需要升级': 'Update required', '已加入下载队列': 'Download queued',
  '此环境未配置应用升级地址。': 'No app update feed is configured for this environment.',
}
const messages = { en, zh: Object.fromEntries(Object.keys(en).map(key => [key, key])) }
export const t = (key, params) => shell.preferences.t(key, params)
const el = id => document.getElementById(id)
const labels = []
for (const item of document.querySelectorAll('h1,h2,label,option,button,output')) {
  const node = item.firstChild
  if (node?.nodeType === Node.TEXT_NODE) labels.push([node, node.data.trim()])
}

function render(state) {
  for (const [node, key] of labels) node.data = t(key)
  el('theme').value = state.theme
  el('locale').value = state.locale
  el('file-url').placeholder = t('支持跨域读取的 HTTPS 地址')
  el('preview').alt = t('已选图片')
  if (el('text').value === el('text').defaultValue) {
    el('text').value = el('text').defaultValue = t('来自 App Shell 的问候')
  }
  window.dispatchEvent(new Event('demo:language'))
}

await shell.ready()
render(await shell.preferences.configure({ messages, fallback: 'zh' }))
await shell.preferences.on('change', render)
for (const key of ['theme', 'locale']) {
  el(key).onchange = async event => {
    try { await shell.preferences.set({ [key]: event.target.value }) }
    catch (error) { el('tool-status').textContent = error.message }
  }
}

const check = el('check-version')
const open = el('open-update')
const version = el('version-result')
check.hidden = false
check.onclick = async () => {
  open.hidden = true
  if (!shell.supports('appUpdate.check')) {
    version.textContent = t('此环境未配置应用升级地址。')
    return
  }
  check.disabled = true
  version.textContent = t('正在检查…')
  try {
    const release = await shell.appUpdate.check()
    const label = { current: '当前已是最新版本', optional: '有新版本', required: '需要升级' }[release.status]
    version.textContent = [t(label), release.status === 'current' ? release.currentVersion : release.version,
      release.status === 'current' ? '' : release.notes].filter(Boolean).join(' · ')
    open.hidden = release.status === 'current' || !shell.supports('appUpdate.open')
  } catch (error) { version.textContent = error.message }
  finally { check.disabled = false }
}
open.onclick = async () => {
  try { await shell.appUpdate.open() } catch (error) { version.textContent = error.message }
}

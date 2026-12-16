import { shell, t } from './ui.js'

const panel = document.querySelector('#kit')
const result = document.querySelector('#result')
const text = document.querySelector('#text')
const preview = document.querySelector('#preview')
const shareImage = document.querySelector('#share-image')
const buttons = [...document.querySelectorAll('[data-action]')]
let image

function showImage(blob) {
  if (image) URL.revokeObjectURL(preview.src)
  image = blob
  preview.src = URL.createObjectURL(blob)
  preview.hidden = false
  shareImage.hidden = !shell.supports('share.open')
  return blob.type + ' · ' + Math.ceil(blob.size / 1024) + ' KiB'
}

const actions = {
  'camera.takePhoto': async () => showImage(await shell.camera.takePhoto()),
  'photos.pick': async () => showImage(await shell.photos.pick()),
  'scanner.scan': async () => {
    const { text, format } = await shell.scanner.scan()
    return format + ' · ' + text
  },
  'location.getCurrentPosition': async () => {
    const { latitude, longitude, accuracy } = await shell.location.getCurrentPosition()
    return t('纬度 {lat}，经度 {lon}，精度约 {m} 米', { lat: latitude, lon: longitude, m: Math.round(accuracy) })
  },
  'biometrics.authenticate': async () => {
    if (!(await shell.biometrics.isAvailable()).available) return t('本机未开启可用的生物识别方式。')
    await shell.biometrics.authenticate({ reason: t('确认本机用户身份') })
    return t('已通过本机验证。')
  },
  'clipboard.writeText': async () => {
    await shell.clipboard.writeText(text.value)
    return t('已复制文本。')
  },
  'clipboard.readText': async () => {
    text.value = await shell.clipboard.readText()
    return text.value ? t('已粘贴到输入框。') : t('剪贴板没有可读文本。')
  },
  'share.open': async button => {
    await shell.share.open(button === shareImage ? { image } : { text: text.value })
    return t('已打开系统分享面板。')
  },
}

async function setup() {
  for (const button of buttons) {
    const action = button.dataset.action
    button.hidden = button === shareImage || !shell.supports(action)
    button.onclick = async () => {
      for (const item of buttons) item.disabled = true
      result.textContent = t('正在等待设备响应…')
      try { result.textContent = await actions[action](button) }
      catch (error) {
        result.textContent = error.code === 'CANCELLED' ? t('已取消。') : error.message + ' (' + error.code + ')'
      } finally {
        for (const item of buttons) item.disabled = false
      }
    }
  }
  document.querySelector('#editor').hidden = !shell.supports('clipboard') && !shell.supports('share.open')
  panel.hidden = !buttons.some(button => !button.hidden)
}

setup().catch(error => {
  result.textContent = error.message
  for (const button of buttons) button.hidden = true
  panel.hidden = false
})

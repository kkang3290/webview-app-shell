'use strict'

const { createQueue } = require('./queue.cjs')
let queue

// 下载目录暂时不可用时允许主窗口启动，下一次插件调用再尝试恢复。
function initialize({ userData }) {
  if (queue) return
  try { queue = createQueue(userData) }
  catch (error) {
    if (!error.code || !error.syscall) throw error
  }
}

exports.onShellStart = initialize
for (const name of ['enqueue', 'list', 'get', 'pause', 'resume', 'cancel', 'remove']) {
  exports[name] = async (input, ctx) => {
    initialize(ctx)
    if (!queue) throw new Error('FILE_ERROR')
    return queue[name](input)
  }
}

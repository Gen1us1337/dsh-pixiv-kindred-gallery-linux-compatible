/**
 * 原生弹窗：headless Linux 没有桌面会话，无法弹出系统对话框。
 * 保留 popup 接口（调用方已按 'unsupported' 处理，不阻塞后台任务）。
 *
 * 用户要的「看得见」改由 DSH 面板 / duty.log / 通知消息承担。
 */
export function popup({ log = () => {} } = {}) {
  log('headless Linux：没有桌面弹窗，跳过')
  return 'unsupported'
}

const tauri = window.__TAURI__
const invoke = tauri?.core?.invoke
const channel = tauri?.core?.Channel

if (typeof invoke === 'function' && !window.host) {
  const platform = /Mac|iPhone|iPad/.test(navigator.platform) ? 'darwin'
    : /Win/.test(navigator.platform) ? 'win32'
      : 'linux'

  // Tauri 命令返回的 Rust String 错误不是 Error 实例, 统一转成 Error 以保留 error.message
  function toError(error, fallback = '桌面命令执行失败') {
    if (error instanceof Error) return error
    const text = typeof error === 'string' ? error.trim() : String(error ?? '').trim()
    return new Error(text || fallback)
  }

  function call(command, args) {
    const promise = args === undefined ? invoke(command) : invoke(command, args)
    return promise.catch((error) => { throw toError(error) })
  }

  function normalizeShortcut(accelerator) {
    return String(accelerator || '')
      .split('+')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
      .map((part) => part === 'option' ? 'alt' : part)
      .sort()
      .join('+')
  }

  const secureStorage = {
    getSession: () => call('secure_storage_get', { key: 'session' }),
    setSession: (json) => call('secure_storage_set', { key: 'session', value: String(json ?? '') }),
    clearSession: () => call('secure_storage_clear', { key: 'session' }),
    getBackupSecrets: () => call('secure_storage_get', { key: 'backup-secrets' }),
    setBackupSecrets: (json) => call('secure_storage_set', { key: 'backup-secrets', value: String(json ?? '') }),
    clearBackupSecrets: () => call('secure_storage_clear', { key: 'backup-secrets' }),
    getPat: () => call('secure_storage_get', { key: 'pat' }),
    clearPat: () => call('secure_storage_clear', { key: 'pat' })
  }

  let launcherHotkey = ''
  let hotkeyWarning = ''
  const defaultHotkey = 'Alt+Space'
  const reservedShortcuts = new Set(['alt+v', ...(platform === 'win32' ? ['f1'] : [])])

  async function registerLauncherHotkey(accelerator) {
    if (!channel) return { ok: false, error: 'Tauri 全局快捷键接口不可用' }
    const next = String(accelerator || defaultHotkey).trim()
    if (!next) return { ok: false, error: '快捷键不能为空' }
    if (reservedShortcuts.has(normalizeShortcut(next))) {
      return { ok: false, error: '该快捷键已被内置工具保留, 请选择其他组合' }
    }
    try {
      const events = new channel()
      events.onmessage = (event) => {
        if (event?.state !== 'Pressed') return
        call('window_toggle_visibility').catch(() => {})
      }
      await call('plugin:global-shortcut|register', { shortcuts: [next], handler: events })
      if (launcherHotkey && launcherHotkey !== next) {
        await call('plugin:global-shortcut|unregister', { shortcuts: [launcherHotkey] }).catch(() => {})
      }
      launcherHotkey = next
      hotkeyWarning = ''
      return { ok: true, hotkey: next }
    } catch (error) {
      return { ok: false, error: toError(error, '该快捷键无法注册').message }
    }
  }

  function listenEvent(name, callback, mapPayload = (event) => event?.payload) {
    let off
    tauri.event?.listen?.(name, (event) => callback(mapPayload(event))).then((unlisten) => { off = unlisten }).catch(() => {})
    return () => off?.()
  }

  window.host = {
    app: {
      platform,
      getVersion: () => call('app_version')
    },
    clipboard: {
      readText: () => call('clipboard_read_text'),
      writeText: (text) => call('clipboard_write_text', { text: String(text ?? '') })
    },
    clipboardHistory: {
      supported: ['darwin', 'win32', 'linux'].includes(platform),
      list: (options) => call('clipboard_history_list', { query: options || {} }),
      setLimit: (limit) => call('clipboard_history_set_limit', { limit }),
      remove: (id) => call('clipboard_history_remove', { id }),
      setFavorite: (id, favorite) => call('clipboard_history_set_favorite', { id, favorite }),
      clear: () => call('clipboard_history_clear'),
      copy: async (id) => ({ copied: await call('clipboard_history_copy', { id }) }),
      paste: async (id) => {
        const result = await call('clipboard_history_paste', { id })
        if (result?.pasted) return result
        const shortcut = result?.shortcut || (platform === 'darwin' ? 'Cmd + V' : 'Ctrl + V')
        return {
          ...result,
          copied: Boolean(result?.copied ?? true),
          pasted: false,
          error: result?.needsPermission
            ? '已复制, 请在系统设置中授予辅助功能权限以自动粘贴, 或直接按 ' + shortcut
            : '已复制, 请在目标应用按 ' + shortcut + ' 粘贴'
        }
      },
      dismiss: () => Promise.resolve(),
      openAccessibilitySettings: () => call('clipboard_history_open_accessibility_settings'),
      onChange: (callback) => listenEvent('host:clipboard-history-changed', callback, () => undefined),
      onShow: (callback) => listenEvent('host:clipboard-history-show', callback, () => undefined)
    },
    capture: {
      supported: ['win32', 'darwin', 'linux'].includes(platform),
      permission: () => call('capture_permission'),
      openSettings: () => call('capture_open_settings'),
      screenshot: () => call('capture_screenshot_trigger'),
      captureScreen: () => call('capture_screen_frame'),
      copyPng: (dataUrl) => call('capture_copy_png', { dataUrl }),
      savePng: (dataUrl) => call('capture_save_png', { dataUrl }),
      ocrPng: (dataUrl) => call('capture_ocr_png', { dataUrl }),
      screenshotStatus: () => call('capture_status'),
      onScreenshotTrigger: (callback) => listenEvent('host:screenshot-trigger', callback, () => undefined),
      onScreenshotStatus: (callback) => listenEvent('host:screenshot-status', callback)
    },
    system: {
      supported: ['darwin', 'win32', 'linux'].includes(platform),
      platform,
      openStartupSettings: () => call('system_open_startup_settings'),
      searchFiles: (query) => call('system_search_files', { query }),
      openSearchResult: async (id, action) => {
        try {
          await call('system_open_search_result', { id, action })
          return {}
        } catch (error) {
          return { error: toError(error, '无法打开该项目').message }
        }
      },
      listStartup: () => call('system_list_startup'),
      removeStartup: (id) => call('system_remove_startup', { id }),
      listProcesses: () => call('system_list_processes'),
      endProcesses: (id, mode, expectedIds) => call('system_end_processes', { request: { id, mode, expectedIds } }),
      readLoad: () => call('system_read_load')
    },
    shell: {
      openExternal: (url) => call('shell_open_external', { url: String(url ?? '') })
    },
    window: {
      minimize: () => call('window_minimize'),
      toggleMaximize: () => call('window_toggle_maximize'),
      close: () => call('window_close'),
      hide: () => call('window_hide')
    },
    settings: {
      get: async () => {
        const value = await call('settings_get')
        return {
          ...value,
          hotkey: launcherHotkey || value.hotkey || defaultHotkey,
          requestedHotkey: value.hotkey || defaultHotkey,
          defaultHotkey,
          warning: hotkeyWarning || value.warning || ''
        }
      },
      setHotkey: async (accelerator) => {
        const result = await registerLauncherHotkey(accelerator)
        if (!result.ok) return result
        await call('settings_set_hotkey', { accelerator })
        return result
      }
    },
    secureStorage,
    updates: {
      status: () => call('updates_status'),
      check: () => call('updates_check'),
      download: () => call('updates_download'),
      install: () => call('updates_install'),
      onChange: (callback) => listenEvent('host:update-state', callback)
    },
    apps: {
      list: () => call('apps_list'),
      launch: async (id) => {
        try {
          await call('apps_launch', { id })
          return {}
        } catch (error) {
          return { error: toError(error, '无法启动该应用').message }
        }
      }
    },
    video: {
      extractSources: (url) => call('video_extract_sources', { url: String(url ?? '') }),
      onSourceFound: (callback) => listenEvent('host:video-source-found', callback),
      onExtractionLog: (callback) => listenEvent('host:video-log', callback),
      stopExtraction: async () => {},
      showBrowser: null
    },
    oauth: {
      deviceInit: (clientId, scope) => call('oauth_device_init', { clientId, scope }),
      devicePoll: (clientId, deviceCode) => call('oauth_device_poll', { clientId, deviceCode })
    },
    backupOAuth: {
      authorize: (authUrl, redirectUri, title) => call('backup_oauth_authorize', { authUrl, redirectUri, title })
    },
    webDav: {
      request: (request) => call('webdav_request', { request })
    },
    baiduNetdisk: {
      request: (request) => call('baidu_netdisk_request', { request })
    }
  }

  async function registerClipboardShortcut() {
    if (!['darwin', 'win32', 'linux'].includes(platform) || !channel) return
    const events = new channel()
    events.onmessage = (event) => {
      if (event?.state === 'Pressed') call('clipboard_history_show').catch(() => {})
    }
    await call('plugin:global-shortcut|register', { shortcuts: ['Alt+V'], handler: events })
  }

  async function registerInitialHotkey() {
    const settings = await call('settings_get').catch(() => ({}))
    const requested = String(settings?.hotkey || defaultHotkey)
    const result = await registerLauncherHotkey(requested)
    if (!result.ok) {
      if (requested !== defaultHotkey) {
        const fallback = await registerLauncherHotkey(defaultHotkey)
        hotkeyWarning = fallback.ok
          ? `快捷键 ${requested} 无法注册, 已回退到 ${defaultHotkey}`
          : result.error
      } else {
        hotkeyWarning = result.error
      }
    }
  }

  async function registerCaptureShortcut() {
    if (platform !== 'win32' || !channel) return
    const events = new channel()
    events.onmessage = (event) => {
      if (event?.state === 'Pressed') call('capture_screenshot_trigger').catch(() => {})
    }
    await call('plugin:global-shortcut|register', { shortcuts: ['F1'], handler: events }).catch(() => {})
  }

  registerInitialHotkey().catch(() => {})
  registerClipboardShortcut().catch(() => {})
  registerCaptureShortcut().catch(() => {})
}
